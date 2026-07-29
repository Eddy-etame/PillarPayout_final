// ============================================================================
// lib/receipt.test.js — THE RECEIPT MUST NEVER CERTIFY A PAYMENT THAT DID NOT
// HAPPEN.
//
// A receipt is this product's entire answer to "do they actually pay?". Its
// value is not that it is signed — it is that a signed one is TRUE. A production
// deploy carrying PAYMENTS_ALLOW_MOCK=1 settles withdrawals through the mock
// adapter while writing to the REAL wallet, and before the guard under test it
// happily minted verifiable proof-of-payment for money that never left the
// building. That is a forgery the house signed itself, so it gets a test.
// ============================================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  issueReceipt,
  keyMatches,
  makeRef,
  receiptKey,
  receiptsEnabled,
  settlementIsReal,
} from './receipt.js';

// A signing secret is present for every case, so a refusal can only ever be
// caused by the simulation guard — never by "receipts are disabled".
process.env.RECEIPT_HASH_SECRET = process.env.RECEIPT_HASH_SECRET || 'a'.repeat(64);

/**
 * Run `fn` with the given env applied, then restore. The assertions must execute
 * INSIDE the scope: settlementIsReal() reads process.env at call time, so
 * restoring first would test the ambient environment instead of the case.
 */
function withEnv(env, fn) {
  const keys = ['NODE_ENV', 'PAYMENTS_ALLOW_MOCK', 'PAYMENTS_MODE'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return fn();
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test('development may mint receipts — the flow must stay walkable locally', () => {
  withEnv({ NODE_ENV: 'development', PAYMENTS_ALLOW_MOCK: undefined }, () => {
    assert.equal(settlementIsReal(), true);
    assert.equal(receiptsEnabled(), true);
  });
});

test('development may mint receipts even with the mock break-glass set', () => {
  withEnv({ NODE_ENV: 'development', PAYMENTS_ALLOW_MOCK: '1' }, () => {
    assert.equal(settlementIsReal(), true);
  });
});

test('production WITHOUT the mock break-glass mints receipts (the real-money path)', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_ALLOW_MOCK: undefined }, () => {
    assert.equal(settlementIsReal(), true);
  });
});

test('production WITH PAYMENTS_ALLOW_MOCK=1 refuses — this is the forgery case', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_ALLOW_MOCK: '1' }, () => {
    assert.equal(settlementIsReal(), false);
  });
});

test('the break-glass is the only production escape — PAYMENTS_MODE=mock alone does not open it', () => {
  // PAYMENTS_MODE=mock in production without the flag makes the payment routes
  // answer 503 (mockBlocked), so nothing settles and the question is moot — but
  // the guard must still report the deploy as real rather than silently refusing
  // receipts on a correctly-configured demo.
  withEnv({ NODE_ENV: 'production', PAYMENTS_MODE: 'mock', PAYMENTS_ALLOW_MOCK: undefined }, () => {
    assert.equal(settlementIsReal(), true);
  });
});

test('issueReceipt refuses with simulated_settlement and never touches the database', async () => {
  // Any use of this client is a failure: the guard must return BEFORE the row is
  // read or written, so a simulated payout leaves no receipt trace at all.
  const admin = {
    from() {
      throw new Error('issueReceipt touched the database on a simulated settlement');
    },
    rpc() {
      throw new Error('issueReceipt called an RPC on a simulated settlement');
    },
  };

  const r = await withEnv({ NODE_ENV: 'production', PAYMENTS_ALLOW_MOCK: '1' }, () =>
    issueReceipt(admin, {
      id: 4242,
      user_id: '00000000-0000-0000-0000-000000000001',
      created_at: '2026-07-29T10:00:00.000Z',
      updated_at: '2026-07-29T10:06:00.000Z',
    })
  );

  assert.equal(r.ok, false);
  assert.equal(r.code, 'simulated_settlement');
  assert.equal(r.ref, undefined, 'a refused receipt must not carry a reference');
  assert.equal(r.key, undefined, 'a refused receipt must not carry a verification key');
});

test('the guard is checked before bad_input — the refusal cannot be probed away', async () => {
  // Deliberately invalid input: the simulation refusal must still win, so the
  // reason a caller sees never depends on how well-formed their request was.
  const r = await withEnv({ NODE_ENV: 'production', PAYMENTS_ALLOW_MOCK: '1' }, () =>
    issueReceipt(null, null)
  );
  assert.equal(r.code, 'simulated_settlement');
});

test('the guard is not a blanket off-switch — real refs still sign and verify', () => {
  withEnv({ NODE_ENV: 'production', PAYMENTS_ALLOW_MOCK: undefined }, () => {
    const ref = makeRef(4242);
    assert.match(ref, /^PP-[0-9ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);
    assert.equal(keyMatches(ref, receiptKey(ref)), true);
    assert.equal(keyMatches(ref, 'deadbeefcafe'), false);
  });
});
