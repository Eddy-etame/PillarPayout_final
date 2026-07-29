// ============================================================================
// PillarPayout — Mobile Money provider adapters (MTN MoMo + Orange Money + INTOUCH)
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
//
// ---------------------------------------------------------------------------
// THE RAIL (Cameroon legal reality)
// ---------------------------------------------------------------------------
// MINAT letter No. 000061/L/MINAT/SG/DAP/SDLP (22 Jan 2025, effective 30 Jan
// 2025) orders every licensed PSP to suspend aggregators serving online gaming,
// and mandates that ALL player top-ups and withdrawals flow through ONE
// designated technical integrator: INTOUCH Cameroun. Direct MTN MoMo / Orange
// Money API integration is therefore NOT legal for a betting product here.
//
// So the operator the PLAYER picks (MTN or Orange — their own SIM) is separated
// from the RAIL we settle over:
//
//   PAYMENTS_RAIL=direct   (default) → mtn/orange adapters talk to the operators
//   PAYMENTS_RAIL=intouch            → the same mtn/orange choices are carried
//                                      by the INTOUCH adapter, gateway='intouch'
//
// Flipping that ONE env var moves the whole product onto the legal rail without
// touching a single line of money logic (settle.js, the routes, the RPC). The
// player-facing UI never changes: they still choose their own network.
// ============================================================================
import crypto from 'crypto';

/* ----------------------------------------------------------------- aliases */
const ALIASES = {
  mtn: 'mtn', momo: 'mtn', mtn_momo: 'mtn', mtn_mobile_money: 'mtn', mtnmomo: 'mtn',
  orange: 'orange', om: 'orange', orange_money: 'orange', orange_mobile_money: 'orange',
  intouch: 'intouch', in_touch: 'intouch', intouch_cm: 'intouch', gutouch: 'intouch',
};

/** Map any user/provider alias to a canonical key ('mtn' | 'orange' | 'intouch' | null). */
export function resolveProviderKey(input) {
  if (!input) return null;
  return ALIASES[String(input).toLowerCase().trim()] || null;
}

/**
 * Which rail settles player money. 'direct' = operator APIs (pre-licence /
 * non-CM), 'intouch' = the MINAT-mandated aggregator. Env only.
 */
export function paymentsRail() {
  const v = String(process.env.PAYMENTS_RAIL || '').toLowerCase().trim();
  return v === 'intouch' ? 'intouch' : 'direct';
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
  const missing = [];
  if (!subKey) missing.push('MTN_MOMO_SUBSCRIPTION_KEY');
  if (!apiUser) missing.push('MTN_MOMO_API_USER');
  if (!apiKey) missing.push('MTN_MOMO_API_KEY');
  return { subKey, apiUser, apiKey, targetEnv, baseUrl, currency, callbackUrl, missing, hasKeys: missing.length === 0 };
}

function orangeConfig() {
  const clientId = process.env.ORANGE_MOMO_CLIENT_ID || '';
  const clientSecret = process.env.ORANGE_MOMO_CLIENT_SECRET || '';
  const merchantKey = process.env.ORANGE_MOMO_MERCHANT_KEY || '';
  const env = process.env.ORANGE_MOMO_ENV || process.env.ORANGE_ENVIRONMENT || 'sandbox';
  const baseUrl = (process.env.ORANGE_MOMO_BASE_URL || 'https://api.orange.com').replace(/\/$/, '');
  const currency = process.env.ORANGE_MOMO_CURRENCY || 'XAF';
  const callbackUrl = process.env.ORANGE_MOMO_CALLBACK_URL || process.env.PAYMENTS_CALLBACK_URL || '';
  const missing = [];
  if (!clientId) missing.push('ORANGE_MOMO_CLIENT_ID');
  if (!clientSecret) missing.push('ORANGE_MOMO_CLIENT_SECRET');
  if (!merchantKey) missing.push('ORANGE_MOMO_MERCHANT_KEY');
  return { clientId, clientSecret, merchantKey, env, baseUrl, currency, callbackUrl, missing, hasKeys: missing.length === 0 };
}

/* --------------------------------------------------------- INTOUCH config */
// THE LEGAL RAIL. Everything here is env-driven and has NO default that could
// silently point at a guessed endpoint: an unset value means "not configured",
// which means mock, which means 503 in production. Fail closed by construction.
//
// ┌── WHAT TO FILL FROM THE INTOUCH MERCHANT PACK ─────────────────────────────┐
// │ INTOUCH_BASE_URL          Base API origin they issue you (prod vs sandbox  │
// │                           are DIFFERENT hosts — do not reuse).             │
// │ INTOUCH_AGENCY_CODE       Your merchant / agency code.                     │
// │ INTOUCH_LOGIN_AGENT       API agent login   (query-auth pair)              │
// │ INTOUCH_PASSWORD_AGENT    API agent password                               │
// │ INTOUCH_API_KEY           Bearer/API key, IF your contract uses header auth │
// │                           instead of (or in addition to) the agent pair.    │
// │ INTOUCH_DEPOSIT_PATH      Path for a cash-IN / collection request.          │
// │ INTOUCH_PAYOUT_PATH       Path for a cash-OUT / disbursement request.       │
// │ INTOUCH_STATUS_PATH       Optional: transaction-status polling path.        │
// │ INTOUCH_SERVICE_MTN       Service code for an MTN CM cash-in.               │
// │ INTOUCH_SERVICE_ORANGE    Service code for an Orange CM cash-in.            │
// │ INTOUCH_SERVICE_MTN_PAYOUT / INTOUCH_SERVICE_ORANGE_PAYOUT                  │
// │                           Cash-out service codes (often DIFFERENT from the  │
// │                           cash-in ones — confirm, do not assume).           │
// │ INTOUCH_CALLBACK_SECRET   Shared secret / HMAC key for their webhook.       │
// │ INTOUCH_SIGNATURE_HEADER  Header carrying it (default x-callback-secret).   │
// │ INTOUCH_SIGNATURE_SCHEME  'secret' (plain compare) | 'hmac' (HMAC-SHA256    │
// │                           of the raw body, hex).                            │
// │ INTOUCH_CALLBACK_URL      The URL you registered with them (must be the     │
// │                           live domain — see PAYMENTS_CALLBACK_URL).         │
// │ INTOUCH_CONTRACT_VERIFIED Set to 1 ONLY after a human has mapped the        │
// │                           request/response fields below against the pack    │
// │                           and passed a sandbox transaction. Until then the  │
// │                           adapter refuses to leave mock. This is deliberate:│
// │                           an unverified body shape against a live rail is   │
// │                           how you lose real money silently.                 │
// └────────────────────────────────────────────────────────────────────────────┘
function intouchConfig() {
  const baseUrl = (process.env.INTOUCH_BASE_URL || '').replace(/\/$/, '');
  const agencyCode = process.env.INTOUCH_AGENCY_CODE || '';
  const loginAgent = process.env.INTOUCH_LOGIN_AGENT || '';
  const passwordAgent = process.env.INTOUCH_PASSWORD_AGENT || '';
  const apiKey = process.env.INTOUCH_API_KEY || '';
  const depositPath = process.env.INTOUCH_DEPOSIT_PATH || '';
  const payoutPath = process.env.INTOUCH_PAYOUT_PATH || '';
  const statusPath = process.env.INTOUCH_STATUS_PATH || '';
  const services = {
    mtn: { deposit: process.env.INTOUCH_SERVICE_MTN || '', payout: process.env.INTOUCH_SERVICE_MTN_PAYOUT || '' },
    orange: { deposit: process.env.INTOUCH_SERVICE_ORANGE || '', payout: process.env.INTOUCH_SERVICE_ORANGE_PAYOUT || '' },
  };
  const callbackUrl = process.env.INTOUCH_CALLBACK_URL || process.env.PAYMENTS_CALLBACK_URL || '';
  const currency = process.env.INTOUCH_CURRENCY || 'XAF';
  const env = process.env.INTOUCH_ENV || 'sandbox';
  const contractVerified = process.env.INTOUCH_CONTRACT_VERIFIED === '1';

  // Auth is satisfied by EITHER the agent pair OR an API key — contracts differ.
  const hasAuth = Boolean((loginAgent && passwordAgent) || apiKey);

  const missing = [];
  if (!baseUrl) missing.push('INTOUCH_BASE_URL');
  if (!agencyCode) missing.push('INTOUCH_AGENCY_CODE');
  if (!hasAuth) missing.push('INTOUCH_LOGIN_AGENT+INTOUCH_PASSWORD_AGENT (or INTOUCH_API_KEY)');
  if (!depositPath) missing.push('INTOUCH_DEPOSIT_PATH');
  if (!payoutPath) missing.push('INTOUCH_PAYOUT_PATH');
  if (!services.mtn.deposit) missing.push('INTOUCH_SERVICE_MTN');
  if (!services.orange.deposit) missing.push('INTOUCH_SERVICE_ORANGE');
  if (!services.mtn.payout) missing.push('INTOUCH_SERVICE_MTN_PAYOUT');
  if (!services.orange.payout) missing.push('INTOUCH_SERVICE_ORANGE_PAYOUT');
  if (!callbackUrl) missing.push('INTOUCH_CALLBACK_URL (or PAYMENTS_CALLBACK_URL)');
  if (!contractVerified) missing.push('INTOUCH_CONTRACT_VERIFIED=1 (attest the field mapping + a sandbox pass)');

  return {
    baseUrl, agencyCode, loginAgent, passwordAgent, apiKey,
    depositPath, payoutPath, statusPath, services,
    callbackUrl, currency, env, contractVerified,
    missing, hasKeys: missing.length === 0,
  };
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
  // 'pending' can be forced per-request as well as per-deploy. The env flag
  // flips the whole instance (a demo where every payment behaves like a real
  // operator prompt); the per-request hint lets a single QA run walk the
  // asynchronous branch — request → processing → signed callback → settled —
  // without restarting a server other people are using. Both are dev-only: the
  // routes strip `_simulate` in production, and mock mode itself is refused
  // there (mockBlocked).
  const async = process.env.PAYMENTS_MOCK_ASYNC === '1' || opts.simulate === 'pending';
  return {
    ok: true,
    status: async ? 'pending' : 'success',
    providerRef: ref,
    message: async ? 'Invite envoyée (simulation).' : 'Transaction acceptée (simulation).',
    raw: { simulated: true, ...(opts.simulate ? { forced: opts.simulate } : {}) },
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

/* ----------------------------------------------------------- INTOUCH (real) */
// TEMPLATE — VERIFY BEFORE LIVE.
// The shape below (idFromClient / amount / callback / recipientNumber /
// serviceCode / additionnalInfos, with agency+agent credentials on the query
// string) is the INTOUCH "Digital Payment Gateway" pattern. It is written here
// so the wiring, error handling, idempotency and settlement path are all BUILT
// and TESTED — but it is NOT treated as verified: `INTOUCH_CONTRACT_VERIFIED=1`
// is part of hasKeys, so until a human has checked every field against the
// merchant pack and passed a sandbox transaction, this adapter cannot leave
// mock mode and production refuses the payment outright (503).
//
// When the pack arrives, the ONLY things that should need editing are:
//   • intouchBody()      — field names / nesting of the request
//   • intouchReadResult()— where the provider reference and status live
//   • parseIntouch()     — the same, for the webhook payload
// Nothing in settle.js, the routes, or the RPC changes.
function intouchAuthQuery(cfg) {
  const q = new URLSearchParams();
  if (cfg.agencyCode) q.set('agencyCode', cfg.agencyCode);
  if (cfg.loginAgent) q.set('loginAgent', cfg.loginAgent);
  if (cfg.passwordAgent) q.set('passwordAgent', cfg.passwordAgent);
  const s = q.toString();
  return s ? `?${s}` : '';
}

function intouchBody(cfg, { amount, phone, reference, note, service }) {
  return {
    idFromClient: String(reference),
    amount: Number(amount),
    callback: cfg.callbackUrl,
    recipientNumber: msisdn(phone),
    serviceCode: service,
    currency: cfg.currency,
    additionnalInfos: { recipientLastName: 'PillarPayout', comment: note || 'PillarPayout' },
  };
}

function intouchReadResult(json, fallbackRef) {
  const status = normStatus(json?.status ?? json?.state ?? json?.transactionStatus);
  const providerRef =
    json?.idFromGU ?? json?.idFromClient ?? json?.transactionId ?? json?.partnerTransactionId ?? fallbackRef;
  return { status, providerRef: providerRef != null ? String(providerRef) : null };
}

async function intouchCall(cfg, path, payload) {
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (cfg.apiKey) {
    const header = process.env.INTOUCH_AUTH_HEADER || 'Authorization';
    const scheme = process.env.INTOUCH_AUTH_SCHEME ?? 'Bearer';
    headers[header] = scheme ? `${scheme} ${cfg.apiKey}` : cfg.apiKey;
  }
  const url = `${cfg.baseUrl}${path.startsWith('/') ? path : `/${path}`}${intouchAuthQuery(cfg)}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
  const text = await res.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch { json = { raw: text }; }
  if (!res.ok) {
    const err = new Error(`intouch_${res.status}`);
    err.body = json;
    throw err;
  }
  return json;
}

function intouchService(cfg, network, kind) {
  const s = cfg.services[network]?.[kind] || '';
  if (!s) throw new Error(`intouch_missing_service_${network}_${kind}`);
  return s;
}

function makeIntouchOps(network) {
  return {
    async deposit(cfg, args) {
      const service = intouchService(cfg, network, 'deposit');
      const json = await intouchCall(cfg, cfg.depositPath, intouchBody(cfg, { ...args, service }));
      const r = intouchReadResult(json, args.reference);
      if (r.status === 'failed') {
        return { ok: false, status: 'failed', providerRef: r.providerRef, message: "Paiement refusé par l'opérateur.", raw: json };
      }
      // INTOUCH prompts the SIM holder; settlement lands on our webhook.
      return {
        ok: true,
        status: r.status === 'success' ? 'success' : 'pending',
        providerRef: r.providerRef,
        message: 'Invite envoyée. Confirmez sur votre téléphone.',
        raw: json,
      };
    },
    async payout(cfg, args) {
      const service = intouchService(cfg, network, 'payout');
      const json = await intouchCall(cfg, cfg.payoutPath, intouchBody(cfg, { ...args, service }));
      const r = intouchReadResult(json, args.reference);
      if (r.status === 'failed') {
        return { ok: false, status: 'failed', providerRef: r.providerRef, message: 'Le transfert a été refusé.', raw: json };
      }
      return {
        ok: true,
        status: r.status === 'success' ? 'success' : 'pending',
        providerRef: r.providerRef,
        message: 'Transfert initié.',
        raw: json,
      };
    },
  };
}

/**
 * INTOUCH webhook verification. Two schemes, both constant-time:
 *   'secret' — the shared secret arrives verbatim in a header.
 *   'hmac'   — HMAC-SHA256(rawBody, secret) as lowercase hex in that header.
 * Same fail-closed contract as the generic verifier: no secret configured means
 * REJECT in production. A forged INTOUCH callback would be a free deposit.
 */
function verifyIntouch({ headers, rawBody } = {}) {
  const secret = process.env.INTOUCH_CALLBACK_SECRET || process.env.PAYMENTS_CALLBACK_SECRET || '';
  if (!secret) {
    return process.env.NODE_ENV === 'production'
      ? { ok: false, reason: 'no_secret_in_prod' }
      : { ok: true, weak: true };
  }
  const headerName = (process.env.INTOUCH_SIGNATURE_HEADER || 'x-callback-secret').toLowerCase();
  const get = (k) => (typeof headers?.get === 'function' ? headers.get(k) : headers?.[k]);
  const provided = String(get(headerName) || '').trim();
  if (!provided) return { ok: false, reason: 'missing_secret' };

  const scheme = (process.env.INTOUCH_SIGNATURE_SCHEME || 'secret').toLowerCase();
  const expected =
    scheme === 'hmac'
      ? crypto.createHmac('sha256', secret).update(String(rawBody ?? '')).digest('hex')
      : secret;

  // Strip an optional "sha256=" prefix some gateways prepend.
  const got = provided.replace(/^sha256=/i, '');
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return { ok: false, reason: 'bad_secret' };
  return crypto.timingSafeEqual(a, b) ? { ok: true } : { ok: false, reason: 'bad_secret' };
}

/** INTOUCH webhook payload → our canonical shape. `reference` is OUR row id. */
function parseIntouch(body = {}) {
  return {
    reference: body.idFromClient ?? body.partnerTransactionId ?? body.reference ?? body.order_id ?? null,
    providerRef: body.idFromGU ?? body.transactionId ?? body.providerRef ?? null,
    status: normStatus(body.status ?? body.state ?? body.transactionStatus),
    amount: body.amount != null ? Number(body.amount) : null,
  };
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
function makeAdapter({ key, gateway, method, label, cfg, deposit, payout, verify, parse, rail, network }) {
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
    rail: rail || 'direct',
    network: network || key,
    configured: cfg.hasKeys,
    configMissing: cfg.missing || [],
    requestDeposit: (args) => run('DEP', deposit, args),
    requestPayout: (args) => run('WDR', payout, args),
    verifyCallback: verify || verifyGeneric,
    parseCallback: parse || parseGeneric,
  };
}

/* ------------------------------------------------------------------ registry */
const NETWORK_LABEL = { mtn: 'MTN Mobile Money', orange: 'Orange Money' };
const NETWORK_METHOD = { mtn: 'mtn_mobile_money', orange: 'orange_money' };

/**
 * Build the INTOUCH adapter for a given player network. `key` and `method` stay
 * the network's, so the wallet UI, analytics and payment_method column are
 * untouched by the rail switch; only `gateway` becomes 'intouch' (which is what
 * the callback re-resolves on).
 */
function intouchAdapter(network) {
  const net = network === 'orange' ? 'orange' : 'mtn';
  const ops = makeIntouchOps(net);
  return makeAdapter({
    key: net,
    gateway: 'intouch',
    method: NETWORK_METHOD[net],
    label: NETWORK_LABEL[net],
    cfg: intouchConfig(),
    deposit: ops.deposit,
    payout: ops.payout,
    verify: verifyIntouch,
    parse: parseIntouch,
    rail: 'intouch',
    network: net,
  });
}

export function getProvider(input) {
  const key = resolveProviderKey(input);

  // A row/callback that says 'intouch' is ALWAYS served by the INTOUCH adapter,
  // whatever the current rail — otherwise flipping the rail back would orphan
  // in-flight transactions and hand them the wrong verifier.
  if (key === 'intouch') return intouchAdapter(process.env.INTOUCH_DEFAULT_NETWORK || 'mtn');

  // The rail switch: same player choice, different settlement network.
  if ((key === 'mtn' || key === 'orange') && paymentsRail() === 'intouch') return intouchAdapter(key);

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

/** Non-secret status snapshot for health/debug endpoints. Never lists env values. */
export function providersStatus() {
  const out = { rail: paymentsRail() };
  for (const key of ['mtn', 'orange']) {
    const p = getProvider(key);
    out[key] = {
      label: p.label, method: p.method, gateway: p.gateway, mode: p.mode,
      configured: p.configured, mockBlocked: p.mockBlocked, rail: p.rail,
    };
  }
  // The rail we must be able to switch to on licence day — reported even when
  // inactive, so "is INTOUCH ready?" is answerable without a deploy.
  const it = intouchAdapter('mtn');
  out.intouch = {
    active: paymentsRail() === 'intouch',
    mode: it.mode,
    configured: it.configured,
    // Names are useful while wiring, but this endpoint is public — in production
    // publish only how many are outstanding. The boot preflight logs the names.
    ...(process.env.NODE_ENV === 'production'
      ? { missingCount: it.configMissing.length }
      : { missing: it.configMissing }),
  };
  return out;
}

export { normStatus };
