// Security guards for the payment provider layer:
//   1. Callback webhook verification FAILS CLOSED in production (no forged deposit
//      / no forged withdrawal-refund when PAYMENTS_CALLBACK_SECRET is unset).
//   2. Mock mode (which mints fake settlements) is BLOCKED in production unless a
//      deliberate break-glass flag is set — a keyless prod deploy can't credit
//      fake money into real balances.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getProvider, isMockAllowed } from './providers.js';

// --- env sandbox -----------------------------------------------------------
const TOUCHED = ['NODE_ENV', 'PAYMENTS_CALLBACK_SECRET', 'PAYMENTS_ALLOW_MOCK', 'PAYMENTS_MODE',
  // PAYMENTS_RAIL must be cleared too: on the INTOUCH rail these very same
  // getProvider('mtn') calls resolve to the aggregator, not the operator.
  'PAYMENTS_RAIL',
  'MTN_MOMO_SUBSCRIPTION_KEY', 'MTN_MOMO_API_USER', 'MTN_MOMO_API_KEY'];
function withEnv(overrides, fn) {
  const saved = {};
  for (const k of TOUCHED) saved[k] = process.env[k];
  for (const k of TOUCHED) delete process.env[k];        // start from a clean, keyless slate
  for (const [k, v] of Object.entries(overrides)) process.env[k] = v;
  try { return fn(); }
  finally {
    for (const k of TOUCHED) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}
const headers = (obj) => ({ get: (k) => obj[k.toLowerCase()] ?? null });

// --- FIX 1: webhook verifier fails closed in production --------------------

test('verifyCallback: production + no secret => REJECT (fail closed)', () => {
  withEnv({ NODE_ENV: 'production' }, () => {
    const r = getProvider('mtn').verifyCallback({ headers: headers({}) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'no_secret_in_prod');
  });
});

test('verifyCallback: dev + no secret => accept (weak) so local demo settles', () => {
  withEnv({ NODE_ENV: 'development' }, () => {
    const r = getProvider('mtn').verifyCallback({ headers: headers({}) });
    assert.equal(r.ok, true);
    assert.equal(r.weak, true);
  });
});

test('verifyCallback: production + correct secret header => accept', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_CALLBACK_SECRET: 's3cr3t' }, () => {
    const r = getProvider('orange').verifyCallback({ headers: headers({ 'x-callback-secret': 's3cr3t' }) });
    assert.equal(r.ok, true);
  });
});

test('verifyCallback: production + wrong secret => reject', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_CALLBACK_SECRET: 's3cr3t' }, () => {
    const r = getProvider('mtn').verifyCallback({ headers: headers({ 'x-callback-secret': 'nope' }) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad_secret');
  });
});

test('verifyCallback: secret set but header missing => reject', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_CALLBACK_SECRET: 's3cr3t' }, () => {
    const r = getProvider('mtn').verifyCallback({ headers: headers({}) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'missing_secret');
  });
});

test('verifyCallback: mismatched-length secret does not throw (constant-time guard)', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_CALLBACK_SECRET: 'longer-secret' }, () => {
    const r = getProvider('mtn').verifyCallback({ headers: headers({ 'x-callback-secret': 'x' }) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'bad_secret');
  });
});

// --- FIX 2: mock mode blocked in production -------------------------------

test('isMockAllowed: false in production by default', () => {
  withEnv({ NODE_ENV: 'production' }, () => assert.equal(isMockAllowed(), false));
});

test('isMockAllowed: true in non-production', () => {
  withEnv({ NODE_ENV: 'development' }, () => assert.equal(isMockAllowed(), true));
});

test('isMockAllowed: break-glass flag re-enables mock in production', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_ALLOW_MOCK: '1' }, () => assert.equal(isMockAllowed(), true));
});

test('keyless production provider is mockBlocked and refuses to mint a deposit', async () => {
  await withEnv({ NODE_ENV: 'production' }, async () => {
    const p = getProvider('mtn');
    assert.equal(p.mode, 'mock');
    assert.equal(p.mockBlocked, true);
    await assert.rejects(() => p.requestDeposit({ amount: 5000, phone: '690000000', reference: '1' }),
      /mock_payments_disabled_in_production/);
  });
});

test('keyless production payout is also blocked', async () => {
  await withEnv({ NODE_ENV: 'production' }, async () => {
    const p = getProvider('orange');
    assert.equal(p.mockBlocked, true);
    await assert.rejects(() => p.requestPayout({ amount: 5000, phone: '690000000', reference: '1' }),
      /mock_payments_disabled_in_production/);
  });
});

test('production break-glass lets mock settle (deliberate demo)', async () => {
  await withEnv({ NODE_ENV: 'production', PAYMENTS_ALLOW_MOCK: '1' }, async () => {
    const p = getProvider('mtn');
    assert.equal(p.mockBlocked, false);
    const r = await p.requestDeposit({ amount: 5000, phone: '690000000', reference: '1' });
    assert.equal(r.ok, true);
    assert.equal(r.status, 'success');
  });
});

test('dev mock still settles end-to-end (local demo unbroken)', async () => {
  await withEnv({ NODE_ENV: 'development' }, async () => {
    const p = getProvider('mtn');
    assert.equal(p.mode, 'mock');
    assert.equal(p.mockBlocked, false);
    const r = await p.requestDeposit({ amount: 5000, phone: '690000000', reference: '1' });
    assert.equal(r.ok, true);
    assert.equal(r.status, 'success');
  });
});
