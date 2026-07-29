// ============================================================================
// INTOUCH rail — the go-live switch, proven against mock rails today.
//
// What must be true BEFORE the merchant pack exists:
//   1. Flipping PAYMENTS_RAIL=intouch reroutes MTN/Orange without touching the
//      player's choice, the payment_method, or any money logic.
//   2. An unconfigured INTOUCH adapter FAILS CLOSED: mock in dev, 503-shaped
//      refusal in production. Credentials-shaped guesses can never move money.
//   3. INTOUCH_CONTRACT_VERIFIED is part of "configured" — creds alone are not
//      enough to go live against an unverified field mapping.
//   4. The webhook verifier rejects forged callbacks (plain + HMAC schemes).
//   5. A transaction stamped gateway='intouch' always re-resolves to the INTOUCH
//      verifier, even after the rail is flipped back.
// ============================================================================
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { getProvider, providersStatus, paymentsRail } from './providers.js';

const TOUCHED = [
  'NODE_ENV', 'PAYMENTS_MODE', 'PAYMENTS_RAIL', 'PAYMENTS_ALLOW_MOCK', 'PAYMENTS_CALLBACK_SECRET',
  'INTOUCH_BASE_URL', 'INTOUCH_AGENCY_CODE', 'INTOUCH_LOGIN_AGENT', 'INTOUCH_PASSWORD_AGENT',
  'INTOUCH_API_KEY', 'INTOUCH_DEPOSIT_PATH', 'INTOUCH_PAYOUT_PATH',
  'INTOUCH_SERVICE_MTN', 'INTOUCH_SERVICE_ORANGE', 'INTOUCH_SERVICE_MTN_PAYOUT',
  'INTOUCH_SERVICE_ORANGE_PAYOUT', 'INTOUCH_CALLBACK_URL', 'PAYMENTS_CALLBACK_URL',
  'INTOUCH_CALLBACK_SECRET', 'INTOUCH_SIGNATURE_HEADER', 'INTOUCH_SIGNATURE_SCHEME',
  'INTOUCH_CONTRACT_VERIFIED', 'INTOUCH_DEFAULT_NETWORK',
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
const headers = (obj) => ({ get: (k) => obj[k.toLowerCase()] ?? null });

// Full, valid INTOUCH credential set — the state the merchant pack produces.
const FULL_CREDS = {
  PAYMENTS_RAIL: 'intouch',
  INTOUCH_BASE_URL: 'https://api.example-intouch.test',
  INTOUCH_AGENCY_CODE: 'AG123',
  INTOUCH_LOGIN_AGENT: 'agent',
  INTOUCH_PASSWORD_AGENT: 'pw',
  INTOUCH_DEPOSIT_PATH: '/cashin',
  INTOUCH_PAYOUT_PATH: '/cashout',
  INTOUCH_SERVICE_MTN: 'CM_PAIEMENTMARCHAND_MTN',
  INTOUCH_SERVICE_ORANGE: 'CM_PAIEMENTMARCHAND_OM',
  INTOUCH_SERVICE_MTN_PAYOUT: 'CM_CASHOUT_MTN',
  INTOUCH_SERVICE_ORANGE_PAYOUT: 'CM_CASHOUT_OM',
  INTOUCH_CALLBACK_URL: 'https://pillarpayout.cm/api/payments/callback',
  INTOUCH_CONTRACT_VERIFIED: '1',
};

/* ------------------------------------------------- 1. the rail switch */

test('rail=direct: mtn/orange keep the operator gateways', () => {
  withEnv({ NODE_ENV: 'development' }, () => {
    assert.equal(paymentsRail(), 'direct');
    assert.equal(getProvider('mtn').gateway, 'mtn');
    assert.equal(getProvider('orange').gateway, 'orange');
  });
});

test('rail=intouch: same player choice, gateway becomes intouch, method unchanged', () => {
  withEnv({ NODE_ENV: 'development', PAYMENTS_RAIL: 'intouch' }, () => {
    const mtn = getProvider('mtn');
    const orange = getProvider('orange');
    assert.equal(paymentsRail(), 'intouch');
    // gateway (the rail) moves...
    assert.equal(mtn.gateway, 'intouch');
    assert.equal(orange.gateway, 'intouch');
    // ...while everything the UI/analytics/money logic reads stays identical.
    assert.equal(mtn.key, 'mtn');
    assert.equal(orange.key, 'orange');
    assert.equal(mtn.method, 'mtn_mobile_money');
    assert.equal(orange.method, 'orange_money');
    assert.equal(mtn.label, 'MTN Mobile Money');
    assert.equal(mtn.network, 'mtn');
    assert.equal(orange.network, 'orange');
    assert.equal(mtn.rail, 'intouch');
  });
});

test("a row stamped gateway='intouch' still resolves to INTOUCH after the rail flips back", () => {
  withEnv({ NODE_ENV: 'development', PAYMENTS_RAIL: 'direct' }, () => {
    const p = getProvider('intouch'); // what the callback does with tx.gateway
    assert.equal(p.gateway, 'intouch');
    assert.equal(p.rail, 'intouch');
  });
});

/* ------------------------------------------- 2/3. fail closed until filled */

test('unconfigured INTOUCH in production is mockBlocked and refuses to mint a deposit', async () => {
  await withEnv({ NODE_ENV: 'production', PAYMENTS_RAIL: 'intouch' }, async () => {
    const p = getProvider('mtn');
    assert.equal(p.mode, 'mock');
    assert.equal(p.mockBlocked, true);
    assert.equal(p.configured, false);
    await assert.rejects(
      () => p.requestDeposit({ amount: 5000, phone: '690000000', reference: '1' }),
      /mock_payments_disabled_in_production/
    );
  });
});

test('unconfigured INTOUCH names every missing variable', () => {
  withEnv({ NODE_ENV: 'development', PAYMENTS_RAIL: 'intouch' }, () => {
    const missing = getProvider('mtn').configMissing;
    for (const v of ['INTOUCH_BASE_URL', 'INTOUCH_AGENCY_CODE', 'INTOUCH_DEPOSIT_PATH', 'INTOUCH_PAYOUT_PATH']) {
      assert.ok(missing.includes(v), `expected ${v} to be reported missing`);
    }
  });
});

test('credentials WITHOUT INTOUCH_CONTRACT_VERIFIED are not "configured" — cannot go live on a guessed mapping', () => {
  const creds = { ...FULL_CREDS };
  delete creds.INTOUCH_CONTRACT_VERIFIED;
  withEnv({ NODE_ENV: 'production', PAYMENTS_MODE: 'live', ...creds }, () => {
    const p = getProvider('mtn');
    assert.equal(p.configured, false);
    assert.equal(p.mode, 'mock');
    assert.equal(p.mockBlocked, true);
    assert.ok(p.configMissing.some((m) => m.startsWith('INTOUCH_CONTRACT_VERIFIED')));
  });
});

test('full credential set + attestation => live mode, no mock', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_MODE: 'live', ...FULL_CREDS }, () => {
    const p = getProvider('mtn');
    assert.equal(p.configured, true);
    assert.deepEqual(p.configMissing, []);
    assert.equal(p.mode, 'live');
    assert.equal(p.mockBlocked, false);
  });
});

test('a live INTOUCH call that cannot reach the operator fails cleanly (no stack, no credit)', async () => {
  await withEnv({ NODE_ENV: 'production', PAYMENTS_MODE: 'live', ...FULL_CREDS, INTOUCH_BASE_URL: 'http://127.0.0.1:1' }, async () => {
    const r = await getProvider('mtn').requestDeposit({ amount: 5000, phone: '690000000', reference: '42' });
    assert.equal(r.ok, false);
    assert.equal(r.status, 'failed');
    assert.equal(r.message, 'Opérateur injoignable.');
  });
});

/* ------------------------------------------------- 4. webhook verification */

test('INTOUCH callback: production + no secret => REJECT (fail closed)', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_RAIL: 'intouch' }, () => {
    const r = getProvider('mtn').verifyCallback({ headers: headers({}) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'no_secret_in_prod');
  });
});

test('INTOUCH callback: plain secret scheme accepts the right value, rejects a forgery', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_RAIL: 'intouch', INTOUCH_CALLBACK_SECRET: 'sh4red' }, () => {
    const p = getProvider('mtn');
    assert.equal(p.verifyCallback({ headers: headers({ 'x-callback-secret': 'sh4red' }) }).ok, true);
    assert.equal(p.verifyCallback({ headers: headers({ 'x-callback-secret': 'nope!!' }) }).ok, false);
    assert.equal(p.verifyCallback({ headers: headers({}) }).reason, 'missing_secret');
  });
});

test('INTOUCH callback: HMAC scheme validates the raw body signature', () => {
  const secret = 'hmac-key';
  const rawBody = JSON.stringify({ idFromClient: '77', status: 'SUCCESSFUL', amount: 5000 });
  const sig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  withEnv(
    {
      NODE_ENV: 'production', PAYMENTS_RAIL: 'intouch',
      INTOUCH_CALLBACK_SECRET: secret, INTOUCH_SIGNATURE_SCHEME: 'hmac',
      INTOUCH_SIGNATURE_HEADER: 'x-intouch-signature',
    },
    () => {
      const p = getProvider('mtn');
      assert.equal(p.verifyCallback({ headers: headers({ 'x-intouch-signature': sig }), rawBody }).ok, true);
      // sha256= prefix tolerated
      assert.equal(p.verifyCallback({ headers: headers({ 'x-intouch-signature': `sha256=${sig}` }), rawBody }).ok, true);
      // tampered body => rejected (this is the forged-deposit defence)
      const tampered = rawBody.replace('5000', '500000');
      assert.equal(p.verifyCallback({ headers: headers({ 'x-intouch-signature': sig }), rawBody: tampered }).ok, false);
    }
  );
});

test('INTOUCH callback parse maps idFromClient -> our row id and normalises status', () => {
  withEnv({ NODE_ENV: 'development', PAYMENTS_RAIL: 'intouch' }, () => {
    const p = getProvider('mtn');
    const parsed = p.parseCallback({ idFromClient: '123', idFromGU: 'GU-9', status: 'SUCCESSFUL', amount: '5000' });
    assert.equal(parsed.reference, '123');
    assert.equal(parsed.providerRef, 'GU-9');
    assert.equal(parsed.status, 'success');
    assert.equal(parsed.amount, 5000);
    assert.equal(p.parseCallback({ status: 'FAILED' }).status, 'failed');
    assert.equal(p.parseCallback({ status: 'INITIATED' }).status, 'pending');
  });
});

/* ------------------------------------------------------ 5. status snapshot */

test('providersStatus reports the rail and INTOUCH readiness without leaking secrets', () => {
  withEnv({ NODE_ENV: 'development', PAYMENTS_RAIL: 'intouch', ...FULL_CREDS }, () => {
    const st = providersStatus();
    assert.equal(st.rail, 'intouch');
    assert.equal(st.intouch.active, true);
    assert.equal(st.intouch.configured, true);
    const blob = JSON.stringify(st);
    assert.ok(!blob.includes('pw'), 'status must never contain a credential value');
    assert.ok(!blob.includes('AG123'), 'status must never contain the agency code');
  });
});

test('mock still settles end-to-end on the INTOUCH rail in dev (demo unbroken)', async () => {
  await withEnv({ NODE_ENV: 'development', PAYMENTS_RAIL: 'intouch' }, async () => {
    const p = getProvider('orange');
    assert.equal(p.mode, 'mock');
    const r = await p.requestDeposit({ amount: 5000, phone: '690000000', reference: '1' });
    assert.equal(r.ok, true);
    assert.equal(r.status, 'success');
    assert.match(r.providerRef, /^MOCK-INTOUCH-DEP-/);
  });
});
