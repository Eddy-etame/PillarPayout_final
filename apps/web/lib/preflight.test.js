// ============================================================================
// Boot preflight — proves the refusal, not just the table.
//
// The claim under test: a PARTIALLY configured money deploy cannot start, and
// the refusal names the exact variable. Each case removes ONE variable from an
// otherwise-complete go-live env and asserts (a) it blocks, (b) the message
// says which one.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { collectPreflight, runPreflight, formatPreflight } from './preflight.js';

const TOUCHED = [
  'NODE_ENV', 'PAYMENTS_MODE', 'PAYMENTS_RAIL', 'PAYMENTS_ALLOW_MOCK', 'ALLOW_DIRECT_RAIL',
  'SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY',
  'PAYMENTS_CALLBACK_SECRET', 'PAYMENTS_CALLBACK_URL', 'INTOUCH_CALLBACK_SECRET', 'INTOUCH_CALLBACK_URL',
  'KYC_REQUIRED', 'HOUSE_FLOAT', 'MAX_BET', 'MAX_ROUND_EXPOSURE', 'EXPOSURE_PCT', 'MAX_BET_PCT',
  'FRAUD_HASH_SECRET', 'NEXT_PUBLIC_VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY',
  'NEXT_PUBLIC_SITE_URL', 'CORS_ORIGIN', 'MINAT_LICENCE_REF',
  'INTOUCH_BASE_URL', 'INTOUCH_AGENCY_CODE', 'INTOUCH_LOGIN_AGENT', 'INTOUCH_PASSWORD_AGENT',
  'INTOUCH_API_KEY', 'INTOUCH_DEPOSIT_PATH', 'INTOUCH_PAYOUT_PATH',
  'INTOUCH_SERVICE_MTN', 'INTOUCH_SERVICE_ORANGE', 'INTOUCH_SERVICE_MTN_PAYOUT',
  'INTOUCH_SERVICE_ORANGE_PAYOUT', 'INTOUCH_CONTRACT_VERIFIED',
  'PAYMENTS_MIN_DEPOSIT', 'PAYMENTS_MIN_WITHDRAW', 'PAYMENTS_MAX_AMOUNT',
];
function withEnv(overrides, fn) {
  const saved = {};
  for (const k of TOUCHED) saved[k] = process.env[k];
  for (const k of TOUCHED) delete process.env[k];
  for (const [k, v] of Object.entries(overrides)) process.env[k] = v;
  try { return fn(); }
  finally {
    for (const k of TOUCHED) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

// A COMPLETE go-live environment. Every test below breaks exactly one thing.
const GOLIVE = {
  NODE_ENV: 'production',
  PAYMENTS_MODE: 'live',
  PAYMENTS_RAIL: 'intouch',
  NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  PAYMENTS_CALLBACK_SECRET: 'callback-secret',
  PAYMENTS_CALLBACK_URL: 'https://pillarpayout.cm/api/payments/callback',
  KYC_REQUIRED: '1',
  HOUSE_FLOAT: '1000000',
  FRAUD_HASH_SECRET: 'a'.repeat(64),
  NEXT_PUBLIC_SITE_URL: 'https://pillarpayout.cm',
  CORS_ORIGIN: 'https://pillarpayout.cm',
  MINAT_LICENCE_REF: 'MINAT/2026/0001',
  INTOUCH_BASE_URL: 'https://api.intouch.test',
  INTOUCH_AGENCY_CODE: 'AG123',
  INTOUCH_LOGIN_AGENT: 'agent',
  INTOUCH_PASSWORD_AGENT: 'pw',
  INTOUCH_DEPOSIT_PATH: '/cashin',
  INTOUCH_PAYOUT_PATH: '/cashout',
  INTOUCH_SERVICE_MTN: 'S1',
  INTOUCH_SERVICE_ORANGE: 'S2',
  INTOUCH_SERVICE_MTN_PAYOUT: 'S3',
  INTOUCH_SERVICE_ORANGE_PAYOUT: 'S4',
  INTOUCH_CONTRACT_VERIFIED: '1',
};
const without = (...keys) => {
  const e = { ...GOLIVE };
  for (const k of keys) delete e[k];
  return e;
};

const blockingNames = (r) => r.blocking.map((b) => b.name);

/* ------------------------------------------------------------ happy path */

test('a complete go-live env is READY and boots', () => {
  withEnv(GOLIVE, () => {
    const r = collectPreflight();
    assert.equal(r.money, true);
    assert.equal(r.ready, true, `blocking: ${JSON.stringify(blockingNames(r))}`);
    assert.doesNotThrow(() => runPreflight({ log: () => {} }));
  });
});

test('dev boots with nothing configured (the demo must never be blocked)', () => {
  withEnv({ NODE_ENV: 'development' }, () => {
    const r = collectPreflight();
    assert.equal(r.money, false);
    assert.equal(r.ready, true, `blocking: ${JSON.stringify(blockingNames(r))}`);
    assert.doesNotThrow(() => runPreflight({ log: () => {} }));
  });
});

test('production demo (PAYMENTS_MODE=mock) is not money mode and does not demand money vars', () => {
  withEnv({
    NODE_ENV: 'production', PAYMENTS_MODE: 'mock',
    NEXT_PUBLIC_SUPABASE_URL: 'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'k',
  }, () => {
    const r = collectPreflight();
    assert.equal(r.money, false);
    assert.equal(r.ready, true, `blocking: ${JSON.stringify(blockingNames(r))}`);
  });
});

/* --------------------------------------------- one missing var at a time */

const CASES = [
  [['SUPABASE_SERVICE_ROLE_KEY'], 'Supabase admin', /SUPABASE_SERVICE_ROLE_KEY/],
  [['PAYMENTS_CALLBACK_SECRET'], 'Callback secret', /INTOUCH_CALLBACK_SECRET/],
  [['PAYMENTS_CALLBACK_URL'], 'Callback URL', /PAYMENTS_CALLBACK_URL/],
  [['KYC_REQUIRED'], 'KYC_REQUIRED', /cash out/],
  [['HOUSE_FLOAT'], 'HOUSE_FLOAT / limits', /DEMO default/],
  [['FRAUD_HASH_SECRET'], 'FRAUD_HASH_SECRET', /unsalted/],
  [['NEXT_PUBLIC_SITE_URL'], 'NEXT_PUBLIC_SITE_URL', /unset/],
  [['CORS_ORIGIN'], 'CORS_ORIGIN', /allow-all/],
  [['MINAT_LICENCE_REF'], 'MINAT licence ref', /MINAT_LICENCE_REF/],
  [['INTOUCH_CONTRACT_VERIFIED'], 'Provider configured', /INTOUCH_CONTRACT_VERIFIED/],
  [['INTOUCH_BASE_URL'], 'Provider configured', /INTOUCH_BASE_URL/],
];

for (const [missing, rowName, detail] of CASES) {
  test(`money mode REFUSES to start without ${missing.join(', ')}`, () => {
    withEnv(without(...missing), () => {
      const r = collectPreflight();
      assert.equal(r.ready, false, `expected blocking for ${missing}`);
      assert.ok(blockingNames(r).includes(rowName), `expected row "${rowName}", got ${JSON.stringify(blockingNames(r))}`);
      const row = r.blocking.find((b) => b.name === rowName);
      assert.match(row.detail, detail);
      assert.throws(() => runPreflight({ log: () => {} }), new RegExp(rowName.replace(/[/]/g, '.')));
    });
  });
}

/* ------------------------------------------------ the domain-switch trap */

test('THE TRAP: a stale CORS_ORIGIN after a domain move blocks, and says the page will load while sockets die', () => {
  withEnv({ ...GOLIVE, NEXT_PUBLIC_SITE_URL: 'https://pillarpayout.cm', CORS_ORIGIN: 'https://pillarpayout.onrender.com' }, () => {
    const r = collectPreflight();
    assert.equal(r.ready, false);
    const row = r.blocking.find((b) => b.name === 'CORS_ORIGIN');
    assert.ok(row, 'CORS_ORIGIN must block on mismatch');
    assert.match(row.detail, /does NOT contain https:\/\/pillarpayout\.cm/);
    assert.match(row.detail, /EVERY socket will fail/);
  });
});

test('a stale PAYMENTS_CALLBACK_URL on the old domain blocks (settlements would land nowhere)', () => {
  withEnv({ ...GOLIVE, PAYMENTS_CALLBACK_URL: 'https://pillarpayout.onrender.com/api/payments/callback' }, () => {
    const r = collectPreflight();
    const row = r.blocking.find((b) => b.name === 'Callback URL');
    assert.ok(row);
    assert.match(row.detail, /!= site/);
  });
});

test('CORS_ORIGIN accepts a multi-origin allowlist that contains the site', () => {
  withEnv({ ...GOLIVE, CORS_ORIGIN: 'https://www.pillarpayout.cm, https://pillarpayout.cm' }, () => {
    assert.equal(collectPreflight().ready, true);
  });
});

/* ---------------------------------------------------- contradictory state */

test('PAYMENTS_MODE=live together with PAYMENTS_ALLOW_MOCK=1 is refused', () => {
  withEnv({ ...GOLIVE, PAYMENTS_ALLOW_MOCK: '1' }, () => {
    const r = collectPreflight();
    assert.equal(r.ready, false);
    assert.ok(blockingNames(r).includes('PAYMENTS_ALLOW_MOCK'));
  });
});

test('the direct MTN/Orange rail is refused for real money in Cameroon', () => {
  withEnv({ ...GOLIVE, PAYMENTS_RAIL: 'direct' }, () => {
    const r = collectPreflight();
    assert.equal(r.ready, false);
    const row = r.blocking.find((b) => b.name === 'Payment rail');
    assert.ok(row);
    assert.match(row.detail, /30 Jan 2025/);
  });
});

test('ALLOW_DIRECT_RAIL=1 is the documented non-Cameroon escape hatch', () => {
  withEnv({
    ...GOLIVE, PAYMENTS_RAIL: 'direct', ALLOW_DIRECT_RAIL: '1',
    MTN_MOMO_SUBSCRIPTION_KEY: 'k', MTN_MOMO_API_USER: 'u', MTN_MOMO_API_KEY: 'a',
    ORANGE_MOMO_CLIENT_ID: 'c', ORANGE_MOMO_CLIENT_SECRET: 's', ORANGE_MOMO_MERCHANT_KEY: 'm',
  }, () => {
    const r = collectPreflight();
    const railRow = r.blocking.find((b) => b.name === 'Payment rail');
    assert.equal(railRow, undefined, 'rail must not block when explicitly acknowledged');
  });
});

/* ----------------------------------------------------------- presentation */

test('the table renders every row with a verdict line', () => {
  withEnv(GOLIVE, () => {
    const text = formatPreflight(collectPreflight());
    assert.match(text, /REAL MONEY MODE/);
    assert.match(text, /Supabase admin/);
    assert.match(text, /KYC_REQUIRED/);
    assert.match(text, /CORS_ORIGIN/);
    assert.match(text, /VERDICT: READY FOR REAL MONEY/);
  });
});

test('a blocked table still prints in full before the refusal (operators need the whole picture)', () => {
  withEnv(without('KYC_REQUIRED', 'HOUSE_FLOAT'), () => {
    const lines = [];
    assert.throws(() => runPreflight({ log: (s) => lines.push(s) }));
    const text = lines.join('\n');
    assert.match(text, /VERDICT: REFUSING TO START — 2 blocking item\(s\)/);
    assert.match(text, /Supabase admin/); // the healthy rows are shown too
  });
});

test('the preflight never prints a secret value', () => {
  withEnv(GOLIVE, () => {
    const text = formatPreflight(collectPreflight());
    for (const secret of ['service-role-key', 'callback-secret', 'pw', GOLIVE.FRAUD_HASH_SECRET]) {
      assert.ok(!text.includes(secret), `preflight leaked ${secret}`);
    }
  });
});
