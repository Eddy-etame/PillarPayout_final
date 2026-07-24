// ============================================================================
// lib/fraud.js — Referral anti-abuse + fraud guards (SERVER-ONLY).
//
// People are cunning: the classic attack on a referral programme is one person
// farming their own bonus with a swarm of throwaway accounts on the same phone
// or the same connection. This module is the server-side line of defence.
//
// It does FOUR things, none of which ever touch money directly:
//   1. Capture a privacy-preserving device + IP fingerprint from a request
//      (raw IP / UA are hashed with a server pepper — we store equality tokens,
//       never the underlying PII).
//   2. Decide whether a referral link is legitimate (self-referral,
//      same-device / same-IP multi-accounting, device/IP account farming).
//   3. Gate the bonus behind a MIN-WAGER: a referral is worthless until the new
//      player has actually staked real money.
//   4. Impose a DELAYED PAYOUT window after qualification so fraud review /
//      chargebacks have time before the referrer is credited.
//
// The actual crediting stays where it belongs — the game-server's
// adjust_balance() SECURITY DEFINER RPC (see supabase/migrations/0003…). This
// file only produces signals and verdicts. No balance is ever written here.
//
// NEVER import this from client code — it reads the request and uses node:crypto.
// The client counterpart is lib/fingerprint.js.
// ============================================================================
import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// CONFIG — every value is env-overridable but ships with sane defaults so the
// guards work with ZERO configuration. Amounts are FCFA. Times are ms.
// ---------------------------------------------------------------------------
const num = (v, d) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

export const FRAUD_CONFIG = Object.freeze({
  // Cumulative real-money wager the FILLEUL (referred) must reach before the
  // referrer's bonus qualifies. Below this, the referral is dead weight.
  minWager: num(process.env.REFERRAL_MIN_WAGER, 2000),

  // Bonus credited to the PARRAIN (referrer) once a referral qualifies (FCFA).
  bonusAmount: num(process.env.REFERRAL_BONUS, 500),

  // Delay after qualification before the bonus may be paid. Blocks instant
  // farm-and-run and leaves a review/chargeback window. Default: 72h.
  payoutDelayMs: num(process.env.REFERRAL_PAYOUT_DELAY_MS, 72 * 60 * 60 * 1000),

  // How many distinct accounts may share ONE device before a referral is
  // refused. 1 = a device already tied to an account cannot earn another
  // account a referral bonus (the strongest multi-accounting guard).
  maxAccountsPerDevice: num(process.env.FRAUD_MAX_ACCOUNTS_PER_DEVICE, 1),

  // How many distinct accounts may be created from one IP within the window
  // before further referrals from that IP are flagged. Deliberately > device
  // because mobile CGNAT (very common in CM) makes IPs heavily shared.
  maxAccountsPerIp: num(process.env.FRAUD_MAX_ACCOUNTS_PER_IP, 3),
  ipWindowMs: num(process.env.FRAUD_IP_WINDOW_MS, 30 * 24 * 60 * 60 * 1000),

  // How an EXACT referrer/referred IP collision is treated:
  //   'block' (default — matches the spec) | 'flag' (link but never auto-pay) |
  //   'off' (ignore). Operators in heavy-NAT markets can soften to 'flag'.
  sameIpMode: (process.env.FRAUD_SAME_IP_MODE || 'block').toLowerCase(),
});

// ---------------------------------------------------------------------------
// HASHING — one-way, peppered. We never persist a raw IP, UA or fingerprint;
// we persist a token that only supports equality checks. FRAUD_HASH_SECRET is
// the pepper: with it, a leaked DB can't be brute-forced back to IPs (a tiny
// space otherwise). Without it we still hash (privacy) but warn once.
// ---------------------------------------------------------------------------
const PEPPER = process.env.FRAUD_HASH_SECRET || '';
let _pepperWarned = false;
if (!PEPPER && typeof process !== 'undefined' && process.env.NODE_ENV === 'production' && !_pepperWarned) {
  _pepperWarned = true;
  // eslint-disable-next-line no-console
  console.warn('[fraud] FRAUD_HASH_SECRET is unset — fingerprint hashes are un-peppered. Set it in production.');
}

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/** One-way peppered hash of a stable signal. Empty/blank → null. */
export function hashSignal(value) {
  const v = String(value == null ? '' : value).trim().toLowerCase();
  if (!v) return null;
  return sha256(`${PEPPER}|${v}`);
}

// ---------------------------------------------------------------------------
// REQUEST → RAW SIGNALS
// ---------------------------------------------------------------------------
/** Best-effort real client IP behind Vercel/CF/nginx proxies. */
export function clientIp(request) {
  const h = request?.headers;
  if (!h || typeof h.get !== 'function') return '';
  const xff = h.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return (
    h.get('cf-connecting-ip') ||
    h.get('x-real-ip') ||
    h.get('x-vercel-forwarded-for') ||
    ''
  ).trim();
}

/** Coarse network block for softer matching: IPv4 /24, IPv6 /48. */
function subnetOf(ip) {
  if (!ip) return '';
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}::/48`;
  const p = ip.split('.');
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.0/24` : ip;
}

/**
 * Extract the full signal bundle from a request (+ client-supplied fingerprint).
 * The client fingerprint is ALREADY a hash of stable device signals; we re-hash
 * it with the pepper so the token stored server-side differs from the client's.
 * Returns hashes only (plus the raw ip, kept out of the DB, for logging).
 */
export function captureSignals(request, body = {}) {
  const ip = clientIp(request);
  const h = request?.headers;
  const ua = (h?.get?.('user-agent') || '').trim();
  const lang = (h?.get?.('accept-language') || '').trim();
  const fp = String(body?.fingerprint || body?.fp || '').trim();
  return {
    ip, // raw — for server logs only, NOT persisted
    ipHash: hashSignal(ip),
    subnetHash: hashSignal(subnetOf(ip)),
    uaHash: hashSignal(ua),
    langHash: hashSignal(lang),
    deviceHash: fp ? hashSignal(fp) : null,
  };
}

// ---------------------------------------------------------------------------
// PERSISTENCE — device_signals (see migration 0003). Every insert is best
// effort telemetry: a failure must never break the user-facing flow.
// ---------------------------------------------------------------------------
const EVENTS = new Set(['signup', 'login', 'bet', 'referral', 'deposit', 'withdraw']);

/** Record one device/IP observation for a user. Silent on any error. */
export async function recordSignal(admin, { userId, event, signals }) {
  if (!admin || !userId || !signals) return;
  try {
    await admin.from('device_signals').insert({
      user_id: userId,
      event: EVENTS.has(event) ? event : 'unknown',
      ip_hash: signals.ipHash,
      subnet_hash: signals.subnetHash,
      device_hash: signals.deviceHash,
      ua_hash: signals.uaHash,
      lang_hash: signals.langHash,
    });
  } catch {
    /* telemetry only — never throw into the request path */
  }
}

/** All device/ip/subnet hashes ever seen for a user (recent-first, capped). */
async function signalsFor(admin, userId) {
  const out = { device: new Set(), ip: new Set(), subnet: new Set() };
  if (!admin || !userId) return out;
  try {
    const { data } = await admin
      .from('device_signals')
      .select('device_hash, ip_hash, subnet_hash')
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .limit(60);
    for (const r of data || []) {
      if (r.device_hash) out.device.add(r.device_hash);
      if (r.ip_hash) out.ip.add(r.ip_hash);
      if (r.subnet_hash) out.subnet.add(r.subnet_hash);
    }
  } catch {
    /* table may not exist pre-migration — treat as no history */
  }
  return out;
}

/** Distinct accounts that have used a given device hash (excluding one). */
async function accountsWithDevice(admin, deviceHash, exclude) {
  if (!admin || !deviceHash) return new Set();
  try {
    const { data } = await admin
      .from('device_signals')
      .select('user_id')
      .eq('device_hash', deviceHash)
      .limit(500);
    const s = new Set((data || []).map((r) => r.user_id));
    if (exclude) s.delete(exclude);
    return s;
  } catch {
    return new Set();
  }
}

/** Distinct accounts from an IP hash within a time window (excluding one). */
async function accountsWithIpSince(admin, ipHash, windowMs, exclude) {
  if (!admin || !ipHash) return new Set();
  try {
    const since = new Date(Date.now() - windowMs).toISOString();
    const { data } = await admin
      .from('device_signals')
      .select('user_id')
      .eq('ip_hash', ipHash)
      .gte('created_at', since)
      .limit(500);
    const s = new Set((data || []).map((r) => r.user_id));
    if (exclude) s.delete(exclude);
    return s;
  } catch {
    return new Set();
  }
}

// ---------------------------------------------------------------------------
// THE VERDICT — is this referral link legitimate?
//   decision: 'allow' | 'flag' | 'block'
//     allow — link it, let it qualify normally.
//     flag  — link it (so the graph is honest) but it can NEVER auto-pay; a
//             human must clear the flag first.
//     block — refuse the link outright.
// ---------------------------------------------------------------------------
export async function evaluateReferral(admin, { referrerId, referredId, signals }) {
  const flags = [];
  if (!referrerId || !referredId) return { decision: 'block', reason: 'missing_ids', flags: ['missing_ids'] };

  // 1) Self-referral — the same account cannot refer itself.
  if (referrerId === referredId) return { decision: 'block', reason: 'self_referral', flags: ['self_referral'] };

  // Gather each party's known signal tokens; fold the current request into the
  // referred party's set (this is the freshest, hardest-to-spoof observation).
  const referred = await signalsFor(admin, referredId);
  if (signals?.deviceHash) referred.device.add(signals.deviceHash);
  if (signals?.ipHash) referred.ip.add(signals.ipHash);
  if (signals?.subnetHash) referred.subnet.add(signals.subnetHash);
  const referrer = await signalsFor(admin, referrerId);

  // 2) Same DEVICE between the two accounts → hard multi-accounting signal.
  for (const d of referred.device) {
    if (referrer.device.has(d)) {
      flags.push('same_device');
      break;
    }
  }

  // 3) Same IP / subnet between the two accounts.
  for (const ip of referred.ip) {
    if (referrer.ip.has(ip)) {
      flags.push('same_ip');
      break;
    }
  }
  if (!flags.includes('same_ip')) {
    for (const sn of referred.subnet) {
      if (referrer.subnet.has(sn)) {
        flags.push('same_subnet');
        break;
      }
    }
  }

  // 4) Device farmed across too many accounts overall.
  if (signals?.deviceHash) {
    const accts = await accountsWithDevice(admin, signals.deviceHash, referredId);
    // +1 counts the referred themselves.
    if (accts.size + 1 > FRAUD_CONFIG.maxAccountsPerDevice) flags.push('device_multi');
  }

  // 5) IP farmed across too many accounts within the window.
  if (signals?.ipHash) {
    const accts = await accountsWithIpSince(admin, signals.ipHash, FRAUD_CONFIG.ipWindowMs, referredId);
    if (accts.size + 1 > FRAUD_CONFIG.maxAccountsPerIp) flags.push('ip_multi');
  }

  const uniq = [...new Set(flags)];

  // Severity policy ------------------------------------------------------------
  // Device collisions are the strongest evidence of one human, many accounts →
  // hard block. Exact same-IP is blocked by default (spec) but operators can
  // soften it to a flag for heavy-NAT markets. Subnet / IP-farm are flags:
  // households, cyber-cafés and mobile CGNAT legitimately share these.
  const blockers = new Set(['self_referral', 'same_device', 'device_multi']);
  if (FRAUD_CONFIG.sameIpMode === 'block') blockers.add('same_ip');

  const hardBlock = uniq.find((f) => blockers.has(f));
  if (hardBlock) return { decision: 'block', reason: hardBlock, flags: uniq };

  // Everything remaining is a soft signal. same_ip under 'off' is dropped.
  const softFlags = uniq.filter((f) => !(f === 'same_ip' && FRAUD_CONFIG.sameIpMode === 'off'));
  if (softFlags.length) return { decision: 'flag', reason: softFlags[0], flags: softFlags };

  return { decision: 'allow', reason: null, flags: [] };
}

// ---------------------------------------------------------------------------
// QUALIFICATION — pure helpers (no DB). The min-wager gate and delayed payout
// window. The game-server / cron enforces these via qualify_referral() and
// pay_referral() (migration 0003); these mirror the maths for the API layer.
// ---------------------------------------------------------------------------
/** Progress of a referred player's cumulative wager toward the unlock threshold. */
export function wagerProgress(totalWagered) {
  const required = FRAUD_CONFIG.minWager;
  const wagered = Math.max(0, Number(totalWagered) || 0);
  return {
    required,
    wagered,
    met: wagered >= required,
    remaining: Math.max(0, required - wagered),
    ratio: required > 0 ? Math.min(1, wagered / required) : 1,
  };
}

/** When the bonus becomes payable, given the qualification instant. */
export function payoutUnlockAt(qualifiedAt) {
  const t = qualifiedAt ? new Date(qualifiedAt).getTime() : Date.now();
  return new Date(t + FRAUD_CONFIG.payoutDelayMs).toISOString();
}

/** Has the delayed-payout window elapsed for a given unlock instant? */
export function isPayoutWindowElapsed(unlockAt) {
  if (!unlockAt) return false;
  return Date.now() >= new Date(unlockAt).getTime();
}
