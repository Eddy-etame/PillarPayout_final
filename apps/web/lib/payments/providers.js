// ============================================================================
// PillarPayout — Mobile Money provider adapters (MTN MoMo + Orange Money)
// ----------------------------------------------------------------------------
// A single, clean interface every gateway implements, so the API routes never
// care which operator they talk to. Three run modes, chosen from env only —
// NO secret is ever hardcoded:
//
//   mock     → no keys configured (default). Fully simulated: the operator
//              "accepts" instantly so the whole deposit/withdraw flow settles
//              end-to-end in demo. Clearly flagged in each row's metadata.
//   sandbox  → real keys present, non-production env. Hits the operator sandbox.
//   live     → real keys present, production env.
//
// Override with PAYMENTS_MODE=mock|sandbox|live (mock always wins for demos).
// The sandbox/live branches are real-shaped HTTP calls, guarded so a missing
// credential can never crash a request; until keys exist the mock path runs.
//
// Adapter contract (see makeAdapter):
//   key, gateway, method, label, mode
//   async requestDeposit({ amount, phone, reference, note }) -> Result
//   async requestPayout ({ amount, phone, reference, note }) -> Result
//   verifyCallback({ headers, query, rawBody })              -> { ok, reason? }
//   parseCallback(body)                                      -> { reference, providerRef, status, amount }
//
// Result = { ok, status: 'success'|'pending'|'failed', providerRef, message, raw }
// ============================================================================
import crypto from 'crypto';

/* ----------------------------------------------------------------- aliases */
const ALIASES = {
  mtn: 'mtn', momo: 'mtn', mtn_momo: 'mtn', mtn_mobile_money: 'mtn', mtnmomo: 'mtn',
  orange: 'orange', om: 'orange', orange_money: 'orange', orange_mobile_money: 'orange',
};

/** Map any user/provider alias to a canonical key ('mtn' | 'orange' | null). */
export function resolveProviderKey(input) {
  if (!input) return null;
  return ALIASES[String(input).toLowerCase().trim()] || null;
}

/* ------------------------------------------------------------------ limits */
function envInt(name, fallback) {
  const n = parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}
export const LIMITS = {
  get minDeposit() { return envInt('PAYMENTS_MIN_DEPOSIT', 1000); },
  get minWithdraw() { return envInt('PAYMENTS_MIN_WITHDRAW', 1000); },
  get max() { return envInt('PAYMENTS_MAX_AMOUNT', 1_000_000); },
};

/* -------------------------------------------------------------- phone utils */
/** Strip to digits and drop the +237 country code. e.g. "+237 6 90 00 00 00" -> "690000000" */
export function cleanPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  return d.startsWith('237') ? d.slice(3) : d;
}
export function phoneValid(p) {
  const d = cleanPhone(p);
  return d.length >= 9 && d.length <= 12;
}
/** Full MSISDN with country code, as operators expect. e.g. "690000000" -> "237690000000" */
export function msisdn(p) {
  const d = cleanPhone(p);
  return d.startsWith('237') ? d : `237${d}`;
}

/* ------------------------------------------------------------ status mapping */
function normStatus(s) {
  const v = String(s ?? '').toUpperCase();
  if (['SUCCESS', 'SUCCESSFUL', 'COMPLETED', 'COMPLETE', 'PAID', 'OK', 'DONE'].includes(v)) return 'success';
  if (['FAILED', 'FAILURE', 'REJECTED', 'DENIED', 'ERROR', 'EXPIRED', 'TIMEOUT'].includes(v)) return 'failed';
  if (['CANCELLED', 'CANCELED', 'ABORTED'].includes(v)) return 'cancelled';
  return 'pending';
}

/* ------------------------------------------------------------------ config */
function mtnConfig() {
  const subKey = process.env.MTN_MOMO_SUBSCRIPTION_KEY || '';
  const apiUser = process.env.MTN_MOMO_API_USER || '';
  const apiKey = process.env.MTN_MOMO_API_KEY || process.env.MTN_MOBILE_MONEY_API_KEY || '';
  const targetEnv = process.env.MTN_MOMO_TARGET_ENV || process.env.MTN_ENVIRONMENT || 'sandbox';
  const baseUrl = (process.env.MTN_MOMO_BASE_URL || 'https://sandbox.momodeveloper.mtn.com').replace(/\/$/, '');
  // MTN sandbox only accepts EUR; Cameroon production is XAF (FCFA).
  const currency = process.env.MTN_MOMO_CURRENCY || (targetEnv === 'sandbox' ? 'EUR' : 'XAF');
  const callbackUrl = process.env.MTN_MOMO_CALLBACK_URL || process.env.PAYMENTS_CALLBACK_URL || '';
  return { subKey, apiUser, apiKey, targetEnv, baseUrl, currency, callbackUrl, hasKeys: Boolean(subKey && apiUser && apiKey) };
}

function orangeConfig() {
  const clientId = process.env.ORANGE_MOMO_CLIENT_ID || '';
  const clientSecret = process.env.ORANGE_MOMO_CLIENT_SECRET || '';
  const merchantKey = process.env.ORANGE_MOMO_MERCHANT_KEY || '';
  const env = process.env.ORANGE_MOMO_ENV || process.env.ORANGE_ENVIRONMENT || 'sandbox';
  const baseUrl = (process.env.ORANGE_MOMO_BASE_URL || 'https://api.orange.com').replace(/\/$/, '');
  const currency = process.env.ORANGE_MOMO_CURRENCY || 'XAF';
  const callbackUrl = process.env.ORANGE_MOMO_CALLBACK_URL || process.env.PAYMENTS_CALLBACK_URL || '';
  return { clientId, clientSecret, merchantKey, env, baseUrl, currency, callbackUrl, hasKeys: Boolean(clientId && clientSecret && merchantKey) };
}

function modeFor(hasKeys, env) {
  const forced = (process.env.PAYMENTS_MODE || '').toLowerCase();
  if (forced === 'mock') return 'mock';
  if (forced === 'sandbox') return hasKeys ? 'sandbox' : 'mock';
  if (forced === 'live') return hasKeys ? 'live' : 'mock';
  if (!hasKeys) return 'mock';
  return /prod|live|mtncameroon/.test(String(env)) ? 'live' : 'sandbox';
}

/**
 * Mock mode mints fake settlements (auto-accepts deposits/payouts), so it must
 * NEVER run in a real deploy — a keyless production instance would credit fake
 * money into real balances. Allowed only in a non-production env, or behind an
 * explicit break-glass flag (PAYMENTS_ALLOW_MOCK=1) for a deliberate demo.
 */
export function isMockAllowed() {
  if (process.env.NODE_ENV !== 'production') return true;
  return process.env.PAYMENTS_ALLOW_MOCK === '1';
}

/* -------------------------------------------------------------- mock engine */
// Deterministic-ish simulated operator. Auto-accepts so demos settle end-to-end.
// Set PAYMENTS_MOCK_ASYNC=1 to instead return 'pending' (forces the callback
// path to be exercised, exactly like a real operator prompt).
function mockResult(prefix, opts = {}) {
  const ref = `MOCK-${prefix}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  if (opts.simulate === 'fail') {
    return { ok: false, status: 'failed', providerRef: ref, message: 'Paiement refusé (simulation).', raw: { simulated: true, forced: 'fail' } };
  }
  const async = process.env.PAYMENTS_MOCK_ASYNC === '1';
  return {
    ok: true,
    status: async ? 'pending' : 'success',
    providerRef: ref,
    message: async ? 'Invite envoyée (simulation).' : 'Transaction acceptée (simulation).',
    raw: { simulated: true },
  };
}

/* --------------------------------------------------------------- MTN (real) */
async function mtnToken(cfg, product) {
  const res = await fetch(`${cfg.baseUrl}/${product}/token/`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${cfg.apiUser}:${cfg.apiKey}`).toString('base64'),
      'Ocp-Apim-Subscription-Key': cfg.subKey,
    },
  });
  if (!res.ok) throw new Error(`mtn_token_${res.status}`);
  const j = await res.json();
  if (!j.access_token) throw new Error('mtn_token_empty');
  return j.access_token;
}

async function mtnCollect(cfg, { amount, phone, reference, note }) {
  const token = await mtnToken(cfg, 'collection');
  const refId = crypto.randomUUID();
  const res = await fetch(`${cfg.baseUrl}/collection/v1_0/requesttopay`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Reference-Id': refId,
      'X-Target-Environment': cfg.targetEnv,
      'Ocp-Apim-Subscription-Key': cfg.subKey,
      'Content-Type': 'application/json',
      ...(cfg.callbackUrl ? { 'X-Callback-Url': cfg.callbackUrl } : {}),
    },
    body: JSON.stringify({
      amount: String(amount),
      currency: cfg.currency,
      externalId: String(reference),
      payer: { partyIdType: 'MSISDN', partyId: msisdn(phone) },
      payerMessage: note || 'PillarPayout',
      payeeNote: note || 'PillarPayout',
    }),
  });
  if (res.status !== 202) throw new Error(`mtn_requesttopay_${res.status}`);
  // 202 = accepted; the operator prompts the user and later calls our webhook.
  return { ok: true, status: 'pending', providerRef: refId, message: 'Invite MTN envoyée.', raw: { refId } };
}

async function mtnDisburse(cfg, { amount, phone, reference, note }) {
  const token = await mtnToken(cfg, 'disbursement');
  const refId = crypto.randomUUID();
  const res = await fetch(`${cfg.baseUrl}/disbursement/v1_0/transfer`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'X-Reference-Id': refId,
      'X-Target-Environment': cfg.targetEnv,
      'Ocp-Apim-Subscription-Key': cfg.subKey,
      'Content-Type': 'application/json',
      ...(cfg.callbackUrl ? { 'X-Callback-Url': cfg.callbackUrl } : {}),
    },
    body: JSON.stringify({
      amount: String(amount),
      currency: cfg.currency,
      externalId: String(reference),
      payee: { partyIdType: 'MSISDN', partyId: msisdn(phone) },
      payerMessage: note || 'PillarPayout',
      payeeNote: note || 'PillarPayout',
    }),
  });
  if (res.status !== 202) throw new Error(`mtn_transfer_${res.status}`);
  return { ok: true, status: 'pending', providerRef: refId, message: 'Transfert MTN initié.', raw: { refId } };
}

/* ------------------------------------------------------------ Orange (real) */
async function orangeToken(cfg) {
  const res = await fetch(`${cfg.baseUrl}/oauth/v3/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`orange_token_${res.status}`);
  const j = await res.json();
  if (!j.access_token) throw new Error('orange_token_empty');
  return j.access_token;
}

async function orangeWebPayment(cfg, { amount, reference, note }) {
  const token = await orangeToken(cfg);
  const res = await fetch(`${cfg.baseUrl}/orange-money-webpay/dev/v1/webpayment`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      merchant_key: cfg.merchantKey,
      currency: cfg.currency,
      order_id: String(reference),
      amount,
      return_url: cfg.callbackUrl || '',
      cancel_url: cfg.callbackUrl || '',
      notif_url: cfg.callbackUrl || '',
      lang: 'fr',
      reference: note || 'PillarPayout',
    }),
  });
  if (!res.ok) throw new Error(`orange_webpayment_${res.status}`);
  const j = await res.json();
  // Orange returns a hosted payment_url + a pay_token; settlement lands on notif_url.
  return { ok: true, status: 'pending', providerRef: j.pay_token || j.txnid || String(reference), message: 'Paiement Orange initié.', raw: j };
}

/* --------------------------------------------------------------- callbacks */
// Shared-secret verification for the generic/mock webhook. Real operators use
// their own scheme (MTN: re-GET the transaction status; Orange: signed notif) —
// wire that per-operator once credentials exist. Set PAYMENTS_CALLBACK_SECRET
// to require `x-callback-secret` on every callback.
//
// FAIL CLOSED IN PRODUCTION: with no secret configured, an unauthenticated
// callback could forge `success` (free deposit) or `failed` (withdrawal
// double-spend). So in production a missing secret REJECTS every callback; the
// unsigned "weak" accept survives only in dev/demo where no real money moves.
function verifyGeneric({ headers } = {}) {
  const secret = process.env.PAYMENTS_CALLBACK_SECRET || '';
  if (!secret) {
    return process.env.NODE_ENV === 'production'
      ? { ok: false, reason: 'no_secret_in_prod' }
      : { ok: true, weak: true };
  }
  const get = (k) => (typeof headers?.get === 'function' ? headers.get(k) : headers?.[k]);
  const provided = get('x-callback-secret') || '';
  if (!provided) return { ok: false, reason: 'missing_secret' };
  // Constant-time compare — a `===` string compare leaks length/prefix timing.
  const a = Buffer.from(String(provided));
  const b = Buffer.from(secret);
  if (a.length !== b.length) return { ok: false, reason: 'bad_secret' };
  return crypto.timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'bad_secret' };
}

function parseGeneric(body = {}) {
  return {
    reference: body.reference ?? body.externalId ?? body.order_id ?? body.orderId ?? null,
    providerRef:
      body.providerRef ??
      body.financialTransactionId ??
      body.pay_token ??
      body.txnid ??
      body.transactionId ??
      null,
    status: normStatus(body.status ?? body.state ?? body.txnStatus ?? body.transactionStatus),
    amount: body.amount != null ? Number(body.amount) : null,
  };
}

/* ------------------------------------------------------------ adapter factory */
function makeAdapter({ key, gateway, method, label, cfg, deposit, payout }) {
  const mode = modeFor(cfg.hasKeys, cfg.env || cfg.targetEnv);
  // A mock adapter in production (keyless deploy) would mint fake settlements.
  // Flag it so the routes refuse (503) before any row is written, and make the
  // money-moving path itself throw as a hard backstop — no code path may credit.
  const mockBlocked = mode === 'mock' && !isMockAllowed();
  const run = async (kind, realFn, args) => {
    if (mode === 'mock') {
      if (mockBlocked) {
        const err = new Error('mock_payments_disabled_in_production');
        err.code = 'MOCK_DISABLED';
        throw err;
      }
      return mockResult(`${gateway.toUpperCase()}-${kind}`, { simulate: args?.simulate });
    }
    try {
      return await realFn(cfg, args);
    } catch (e) {
      // Never leak a stack to the caller; report a clean failure the route maps to French.
      return { ok: false, status: 'failed', providerRef: null, message: 'Opérateur injoignable.', raw: { error: String(e?.message || e) } };
    }
  };
  return {
    key,
    gateway,
    method,
    label,
    mode,
    mockBlocked,
    configured: cfg.hasKeys,
    requestDeposit: (args) => run('DEP', deposit, args),
    requestPayout: (args) => run('WDR', payout, args),
    verifyCallback: verifyGeneric,
    parseCallback: parseGeneric,
  };
}

/* ------------------------------------------------------------------ registry */
export function getProvider(input) {
  const key = resolveProviderKey(input);
  if (key === 'mtn') {
    const cfg = mtnConfig();
    return makeAdapter({
      key: 'mtn',
      gateway: 'mtn',
      method: 'mtn_mobile_money',
      label: 'MTN Mobile Money',
      cfg,
      deposit: mtnCollect,
      payout: mtnDisburse,
    });
  }
  if (key === 'orange') {
    const cfg = orangeConfig();
    return makeAdapter({
      key: 'orange',
      gateway: 'orange',
      method: 'orange_money',
      label: 'Orange Money',
      cfg,
      deposit: orangeWebPayment,
      payout: orangeWebPayment, // Orange payout uses the cash-transfer product in prod; scaffolded here.
    });
  }
  return null;
}

/** Non-secret status snapshot for health/debug endpoints. */
export function providersStatus() {
  const out = {};
  for (const key of ['mtn', 'orange']) {
    const p = getProvider(key);
    out[key] = { label: p.label, method: p.method, gateway: p.gateway, mode: p.mode, configured: p.configured, mockBlocked: p.mockBlocked };
  }
  return out;
}

export { normStatus };
