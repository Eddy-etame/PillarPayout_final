// ============================================================================
// PillarPayout — REAL-MONEY BOOT PREFLIGHT
// ----------------------------------------------------------------------------
// One place that answers, at every boot, in one table: "is this process safe to
// take real money?" — and, in production, REFUSES TO START when the answer is
// "half". It extends the fail-closed pattern already in attach.js (no Supabase
// admin => throw) and in providers.js (mock mode blocked in prod) to the whole
// money surface, because the dangerous state is not "misconfigured", it is
// PARTIALLY configured: a live payment rail with no callback secret, a live
// domain with a stale CORS origin, a real book running on the demo float.
//
// Two ideas make this work:
//
//  1. MONEY MODE is derived, not declared. It is on when NODE_ENV=production and
//     PAYMENTS_MODE is not 'mock'. Everything below is only *blocking* in money
//     mode; in dev/demo the same rows print as advisory so you can see exactly
//     what go-live will demand, long before it demands it.
//
//  2. Every blocking row names THE EXACT ENV VAR that is missing. A refusal that
//     doesn't tell you which variable to set is just an outage.
//
// Run it from server.mjs after Next has loaded its env files and before listen().
// ============================================================================

// NOTE ON IMPORTS: this module is loaded by server.mjs as RAW Node ESM, before
// (and outside of) the Next bundler. So it may only import real, extensioned
// relative paths — never a '@/...' alias, and never a module that uses one.
// That is why KYC_REQUIRED is read here directly instead of importing the
// kyc module, which lives behind the alias. Same env var, same semantics.
import { getProvider, providersStatus, paymentsRail, LIMITS, isMockAllowed } from './payments/providers.js';

/** Mirrors lib/kyc.js `kycRequired()` — alias-free so the boot path can use it. */
function kycRequired() {
  const v = String(process.env.KYC_REQUIRED ?? '').toLowerCase().trim();
  return v === '1' || v === 'true' || v === 'yes';
}

const S = {
  READY: 'READY',
  NOT_READY: 'NOT-READY',
  WARN: 'WARN',
  OFF: 'OFF',
};

const env = (k) => {
  const v = process.env[k];
  return v == null ? '' : String(v).trim();
};
const has = (k) => env(k).length > 0;

/** Origin of a URL, or '' when unparseable. Trailing slashes never matter. */
export function originOf(url) {
  try {
    return new URL(String(url)).origin;
  } catch {
    return '';
  }
}

/** CORS_ORIGIN is a comma-separated exact-match allowlist. */
function corsList() {
  return env('CORS_ORIGIN')
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);
}

/**
 * Build the report. Pure — reads process.env only, throws nothing, so it is
 * safe to call from a health endpoint or a test.
 * @returns {{money:boolean, rows:Array, blocking:Array, warnings:Array, ready:boolean}}
 */
export function collectPreflight() {
  const production = process.env.NODE_ENV === 'production';
  const mode = env('PAYMENTS_MODE').toLowerCase();
  // MONEY MODE — the derived truth this whole file turns on.
  const money = production && mode !== 'mock';

  const rows = [];
  /**
   * @param name   short row label
   * @param ok     true => READY
   * @param detail one line the operator can act on
   * @param opts   { blocking, warn, off }
   */
  const row = (name, ok, detail, opts = {}) => {
    let status = ok ? S.READY : S.NOT_READY;
    if (!ok && opts.off) status = S.OFF;
    else if (!ok && opts.warn) status = S.WARN;
    const blocking = Boolean(!ok && opts.blocking && money);
    rows.push({ name, status, detail, blocking });
  };

  /* ---------------------------------------------------- 1. Supabase admin */
  const sbUrl = env('SUPABASE_URL') || env('NEXT_PUBLIC_SUPABASE_URL');
  const sbKey = env('SUPABASE_SERVICE_ROLE_KEY');
  const sbOk = Boolean(sbUrl && sbKey);
  rows.push({
    name: 'Supabase admin',
    status: sbOk ? S.READY : S.NOT_READY,
    detail: sbOk
      ? `service_role present · ${originOf(sbUrl) || sbUrl}`
      : `missing ${!sbUrl ? 'NEXT_PUBLIC_SUPABASE_URL ' : ''}${!sbKey ? 'SUPABASE_SERVICE_ROLE_KEY' : ''}`.trim(),
    // Blocking in ANY production boot, money or not: without it the game server
    // falls back to guest identities (attach.js already refuses — this names it).
    blocking: !sbOk && production,
  });

  /* ---------------------------------------------------- 2. PAYMENTS_MODE  */
  const modeLabel = mode || '(auto)';
  const mockAllowed = isMockAllowed();
  if (money) {
    row('PAYMENTS_MODE', mode === 'live' || mode === 'sandbox' || mode === '', `${modeLabel} · REAL MONEY`, { blocking: true });
  } else {
    row('PAYMENTS_MODE', false, `${modeLabel} · no real money moves`, { off: true });
  }
  // Contradiction: a live rail that is also allowed to mint fake settlements.
  if (mode === 'live' && env('PAYMENTS_ALLOW_MOCK') === '1') {
    rows.push({
      name: 'PAYMENTS_ALLOW_MOCK',
      status: S.NOT_READY,
      detail: 'set to 1 while PAYMENTS_MODE=live — fake settlements into real balances. Unset it.',
      blocking: true,
    });
  } else if (production && env('PAYMENTS_ALLOW_MOCK') === '1') {
    rows.push({
      name: 'PAYMENTS_ALLOW_MOCK',
      status: S.WARN,
      detail: 'break-glass ON in production: deposits/withdrawals are SIMULATED.',
      blocking: false,
    });
  } else if (production && !mockAllowed && mode === 'mock') {
    rows.push({
      name: 'Payments demo guard',
      status: S.WARN,
      detail: 'mock in production without PAYMENTS_ALLOW_MOCK — /api/payments/* answers 503 by design.',
      blocking: false,
    });
  }

  /* ---------------------------------------------------- 3. Rail + provider */
  const rail = paymentsRail();
  const directAck = env('ALLOW_DIRECT_RAIL') === '1';
  if (rail === 'intouch') {
    rows.push({ name: 'Payment rail', status: S.READY, detail: 'intouch — the MINAT-mandated aggregator', blocking: false });
  } else {
    rows.push({
      name: 'Payment rail',
      status: money && !directAck ? S.NOT_READY : S.WARN,
      detail: directAck
        ? 'direct operator APIs · ALLOW_DIRECT_RAIL=1 (non-Cameroon deployment)'
        : 'direct MTN/Orange — ILLEGAL for gaming in CM since 30 Jan 2025. Set PAYMENTS_RAIL=intouch.',
      blocking: money && !directAck,
    });
  }

  const st = providersStatus();
  const activeAdapters = ['mtn', 'orange'].map((k) => getProvider(k));
  const unconfigured = activeAdapters.filter((p) => !p.configured);
  if (unconfigured.length === 0) {
    rows.push({
      name: 'Provider configured',
      status: S.READY,
      detail: `${rail} · mtn=${st.mtn.mode} orange=${st.orange.mode}`,
      blocking: false,
    });
  } else {
    // De-duplicate: on the INTOUCH rail both networks report the same missing set.
    const missing = [...new Set(unconfigured.flatMap((p) => p.configMissing))];
    rows.push({
      name: 'Provider configured',
      status: money ? S.NOT_READY : S.OFF,
      detail: `${rail} not configured — missing: ${missing.join(', ') || 'credentials'}`,
      blocking: money,
    });
  }

  /* ---------------------------------------------------- 4. Callback secret */
  const cbSecretVar = rail === 'intouch' ? 'INTOUCH_CALLBACK_SECRET (or PAYMENTS_CALLBACK_SECRET)' : 'PAYMENTS_CALLBACK_SECRET';
  const cbSecret = rail === 'intouch'
    ? has('INTOUCH_CALLBACK_SECRET') || has('PAYMENTS_CALLBACK_SECRET')
    : has('PAYMENTS_CALLBACK_SECRET');
  row('Callback secret', cbSecret, cbSecret ? 'webhook signature enforced' : `missing ${cbSecretVar} — every callback is rejected in prod`, { blocking: true });

  const cbUrl = env('INTOUCH_CALLBACK_URL') || env('PAYMENTS_CALLBACK_URL');
  const siteUrl = env('NEXT_PUBLIC_SITE_URL');
  const siteOrigin = originOf(siteUrl);
  const cbOrigin = originOf(cbUrl);
  if (!cbUrl) {
    row('Callback URL', false, 'missing PAYMENTS_CALLBACK_URL — the operator has nowhere to confirm a payment', { blocking: true });
  } else if (money && cbOrigin && siteOrigin && cbOrigin !== siteOrigin) {
    rows.push({
      name: 'Callback URL',
      status: S.NOT_READY,
      detail: `${cbOrigin} != site ${siteOrigin} — stale domain; settlements will land nowhere`,
      blocking: true,
    });
  } else if (money && !cbUrl.startsWith('https://')) {
    rows.push({ name: 'Callback URL', status: S.NOT_READY, detail: 'must be https on the live domain', blocking: true });
  } else {
    rows.push({ name: 'Callback URL', status: S.READY, detail: cbUrl, blocking: false });
  }

  /* ---------------------------------------------------- 5. KYC            */
  const kyc = kycRequired();
  row('KYC_REQUIRED', kyc, kyc ? '1 — withdrawals require a verified identity' : '0 — anyone can cash out (AML breach on a live book)', { blocking: true });

  /* ---------------------------------------------------- 6. Float + limits */
  const floatSet = has('HOUSE_FLOAT');
  const houseFloat = Number(env('HOUSE_FLOAT') || 100000);
  const maxBet = Number(env('MAX_BET') || Math.round(houseFloat * Number(env('MAX_BET_PCT') || 0.05)));
  const exposure = Number(env('MAX_ROUND_EXPOSURE') || Math.round(houseFloat * Number(env('EXPOSURE_PCT') || 0.5)));
  if (floatSet) {
    rows.push({
      name: 'HOUSE_FLOAT / limits',
      status: S.READY,
      detail: `float ${houseFloat} · maxBet ${maxBet} · roundExposure ${exposure} FCFA`,
      blocking: false,
    });
  } else {
    rows.push({
      name: 'HOUSE_FLOAT / limits',
      status: money ? S.NOT_READY : S.WARN,
      detail: `HOUSE_FLOAT unset — running on the DEMO default (${houseFloat}); maxBet ${maxBet}, roundExposure ${exposure}`,
      blocking: money,
    });
  }
  rows.push({
    name: 'Payment limits',
    status: S.READY,
    detail: `deposit >= ${LIMITS.minDeposit} · withdraw >= ${LIMITS.minWithdraw} · max ${LIMITS.max} FCFA`,
    blocking: false,
  });

  /* ---------------------------------------------------- 7. Fraud pepper   */
  row('FRAUD_HASH_SECRET', has('FRAUD_HASH_SECRET'), has('FRAUD_HASH_SECRET') ? 'fingerprints peppered' : 'unset — anti-abuse fingerprints are unsalted', { blocking: true });

  /* ---------------------------------------------------- 8. VAPID (push)   */
  const vapid = has('NEXT_PUBLIC_VAPID_PUBLIC_KEY') && has('VAPID_PRIVATE_KEY');
  rows.push({
    name: 'VAPID (push)',
    status: vapid ? S.READY : S.WARN,
    detail: vapid ? 'web-push enabled' : 'unset — install-to-home-screen works, server pushes dormant (not money-blocking)',
    blocking: false,
  });

  /* ---------------------------------------------------- 9. Domain + CORS  */
  if (!siteUrl) {
    row('NEXT_PUBLIC_SITE_URL', false, 'unset — canonical/OG/sitemap URLs and every origin check are guesses', { blocking: true });
  } else if (money && !siteUrl.startsWith('https://')) {
    rows.push({ name: 'NEXT_PUBLIC_SITE_URL', status: S.NOT_READY, detail: `${siteUrl} — must be https`, blocking: true });
  } else {
    rows.push({ name: 'NEXT_PUBLIC_SITE_URL', status: S.READY, detail: siteOrigin || siteUrl, blocking: false });
  }

  // THE DOMAIN-SWITCH TRAP. CORS_ORIGIN is an EXACT match against the browser's
  // Origin header. A stale value still serves HTML perfectly — and silently
  // kills every Socket.IO handshake, so the page loads and the game never
  // starts. That failure looks like "the game is broken", not "a var is wrong",
  // which is why it gets its own blocking row.
  const cors = corsList();
  if (cors.length === 0 || cors.includes('*')) {
    rows.push({
      name: 'CORS_ORIGIN',
      status: money ? S.NOT_READY : S.WARN,
      detail: cors.length === 0 ? 'unset — handshake allow-all (dev fallback)' : "'*' — handshake allow-all",
      blocking: money,
    });
  } else if (siteOrigin && !cors.includes(siteOrigin)) {
    rows.push({
      name: 'CORS_ORIGIN',
      status: S.NOT_READY,
      detail: `[${cors.join(', ')}] does NOT contain ${siteOrigin} — page will load, EVERY socket will fail`,
      blocking: true,
    });
  } else {
    rows.push({ name: 'CORS_ORIGIN', status: S.READY, detail: cors.join(', '), blocking: false });
  }

  /* --------------------------------------------------- 10. The licence    */
  // "The licence is inputed and we move to the real domain name." This is where
  // it is inputed: the MINAT authorization reference. It is a compliance record
  // (it must be displayable in the terms) AND the deliberate human gate — money
  // mode does not start without someone typing the number they were granted.
  const licence = env('MINAT_LICENCE_REF');
  row('MINAT licence ref', Boolean(licence), licence ? licence : 'MINAT_LICENCE_REF unset — no authorization on file for a real-money book', { blocking: true });

  const blocking = rows.filter((r) => r.blocking);
  const warnings = rows.filter((r) => !r.blocking && (r.status === S.WARN || r.status === S.NOT_READY));
  return { money, production, rail, rows, blocking, warnings, ready: blocking.length === 0 };
}

/* --------------------------------------------------------------- rendering */
// The leading mark answers "does this stop the boot?", the STATUS column answers
// "is this ready for real money?". They differ on purpose: outside money mode a
// row can be NOT-READY (a real go-live item) without being STOP (it doesn't
// block a demo). That is what turns this table into the checklist.
function mark(r) {
  if (r.blocking) return 'STOP';
  if (r.status === S.READY) return 'OK  ';
  if (r.status === S.OFF) return '--  ';
  if (r.status === S.WARN) return 'WARN';
  return 'TODO';
}

/** Render the report as a fixed-width table (plain ASCII — safe on any console). */
export function formatPreflight(report) {
  const nameW = Math.max(18, ...report.rows.map((r) => r.name.length));
  const statW = Math.max(9, ...report.rows.map((r) => r.status.length));
  const line = '-'.repeat(nameW + statW + 12);
  const head = report.money
    ? 'PREFLIGHT — REAL MONEY MODE (production, PAYMENTS_MODE != mock)'
    : `PREFLIGHT — ${report.production ? 'production, PAYMENTS_MODE=mock' : 'development'} — no real money moves`;

  const out = [line, head, line];
  for (const r of report.rows) {
    out.push(`${mark(r)} ${r.name.padEnd(nameW)}  ${r.status.padEnd(statW)}  ${r.detail}`);
  }
  out.push(line);
  if (!report.ready) {
    out.push(`VERDICT: REFUSING TO START — ${report.blocking.length} blocking item(s)`);
  } else if (report.money) {
    out.push('VERDICT: READY FOR REAL MONEY');
  } else {
    // The go-live checklist, counted. Everything not READY here is something
    // licence day will demand — visible now, months before it is due.
    const todo = report.rows.filter((r) => r.status === S.NOT_READY || r.status === S.OFF).length;
    out.push(
      `VERDICT: OK to run (no real money) — ${todo} item(s) outstanding for real money, listed above`
    );
  }
  out.push(line);
  return out.join('\n');
}

/**
 * Print the table and, in money mode, REFUSE TO RUN half-configured.
 * @param {{throwOnBlock?:boolean, log?:Function}} opts
 */
export function runPreflight(opts = {}) {
  const report = collectPreflight();
  const log = opts.log || console.log;
  log('\n' + formatPreflight(report) + '\n');

  // Any production boot refuses on a blocking row. In money mode that is the
  // whole table; in a production demo only the money-independent rows (Supabase)
  // can block, because every money row is suppressed outside money mode.
  const shouldThrow = opts.throwOnBlock ?? report.production;
  if (shouldThrow && !report.ready) {
    const lines = report.blocking.map((r) => `  - ${r.name}: ${r.detail}`).join('\n');
    throw new Error(
      '[preflight] refusing to start in real-money mode — half-configured:\n' +
        lines +
        '\n  Fix the variables above, or set PAYMENTS_MODE=mock to run as a demo.'
    );
  }
  return report;
}
