import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allow, escapeHtml, isValidAmount, isValidClientSeed } from '../src/attach.js';
import { config, isOriginAllowed } from '../src/config.js';

// ── Per-event token bucket ───────────────────────────────────────────────────
test('allow() drains a per-key bucket then rejects the overflow', async () => {
  const key = 'user-flood-1';
  const budget = config.rateLimits.balance.points; // default 5
  for (let i = 0; i < budget; i++) {
    assert.equal(await allow('balance', key), true, `emit ${i + 1} within budget`);
  }
  // One past the window budget is rejected cleanly (false, not a throw).
  assert.equal(await allow('balance', key), false, 'over-limit emit is blocked');

  // A different key has its own independent bucket.
  assert.equal(await allow('balance', 'user-flood-2'), true);
});

// ── Payload bounds ───────────────────────────────────────────────────────────
test('isValidAmount accepts finite positives, rejects junk', () => {
  assert.equal(isValidAmount(100), true);
  assert.equal(isValidAmount('250'), true);
  assert.equal(isValidAmount(0), false);
  assert.equal(isValidAmount(-5), false);
  assert.equal(isValidAmount(Number.NaN), false);
  assert.equal(isValidAmount(Infinity), false);
  assert.equal(isValidAmount('abc'), false);
  assert.equal(isValidAmount(undefined), false);
});

test('isValidClientSeed bounds the seed length and allows absence', () => {
  assert.equal(isValidClientSeed(undefined), true, 'optional seed');
  assert.equal(isValidClientSeed('player-entropy'), true);
  assert.equal(isValidClientSeed(''), false, 'empty seed is not genuine entropy');
  assert.equal(isValidClientSeed('x'.repeat(config.clientSeedMaxLen)), true);
  assert.equal(isValidClientSeed('x'.repeat(config.clientSeedMaxLen + 1)), false);
  assert.equal(isValidClientSeed(12345), false, 'must be a string');
});

// ── Chat XSS hardening ───────────────────────────────────────────────────────
test('escapeHtml neutralises markup in chat', () => {
  assert.equal(
    escapeHtml('<img src=x onerror=alert(1)>'),
    '&lt;img src=x onerror=alert(1)&gt;'
  );
  assert.equal(escapeHtml(`a & b "c" 'd'`), 'a &amp; b &quot;c&quot; &#39;d&#39;');
});

// ── CORS allowlist ───────────────────────────────────────────────────────────
test('isOriginAllowed pins to the allowlist, allows non-browser clients', () => {
  const saved = config.corsAllowlist;
  try {
    config.corsAllowlist = ['https://pillarpayout.com'];
    assert.equal(isOriginAllowed('https://pillarpayout.com'), true);
    assert.equal(isOriginAllowed('https://evil.example'), false, 'foreign origin blocked');
    assert.equal(isOriginAllowed(undefined), true, 'no Origin header (native/curl) allowed');

    config.corsAllowlist = []; // local-dev fallback = allow all
    assert.equal(isOriginAllowed('https://anything.example'), true);

    config.corsAllowlist = ['*']; // explicit wildcard = allow all
    assert.equal(isOriginAllowed('https://anything.example'), true);
  } finally {
    config.corsAllowlist = saved;
  }
});

// ── Same-origin survives a stale allowlist (the "salle hors ligne" outage) ────
test('isOriginAllowed always admits the page served by this host', () => {
  const saved = config.corsAllowlist;
  try {
    // A stale dashboard value that no longer names the live host.
    config.corsAllowlist = ['https://pillarpayout.onrender.com'];
    const host = 'pillarpayout-final.onrender.com';
    assert.equal(isOriginAllowed('https://pillarpayout-final.onrender.com', host), true, 'own page connects');
    assert.equal(isOriginAllowed('https://PillarPayout-Final.onrender.com', host), true, 'host compare is case-blind');
    assert.equal(isOriginAllowed('https://evil.example', host), false, 'foreign page still blocked');
    assert.equal(
      isOriginAllowed('https://pillarpayout-final.onrender.com.evil.example', host),
      false,
      'suffix trick blocked'
    );
    assert.equal(isOriginAllowed('http://localhost:3000', 'localhost:3000'), true, 'port is part of the host');
    assert.equal(isOriginAllowed('http://localhost:4000', 'localhost:3000'), false, 'other port blocked');
    assert.equal(isOriginAllowed('not a url', host), false, 'junk origin blocked');
    assert.equal(isOriginAllowed('https://evil.example', undefined), false, 'no Host = no same-origin pass');
  } finally {
    config.corsAllowlist = saved;
  }
});

// ── Boot-time history restore: reads the persisted record, never blocks ──────
import { loadRoundHistory } from '../src/attach.js';
const fakeAdmin = (result) => ({ from: () => ({ select: () => ({ order: () => ({ limit: () => result }) }) }) });

test('loadRoundHistory maps the newest persisted rounds', async () => {
  const rec = await loadRoundHistory(fakeAdmin(Promise.resolve({ data: [{ id: 12, crash_point: '1.50' }, { id: 11, crash_point: 7.08 }], error: null })));
  assert.deepEqual(rec, { history: [{ roundId: 12, crashPoint: 1.5 }, { roundId: 11, crashPoint: 7.08 }], lastRoundId: 12 });
});

test('loadRoundHistory gives up on a hung database instead of holding the room', async () => {
  const t0 = Date.now();
  await assert.rejects(loadRoundHistory(fakeAdmin(new Promise(() => {})), { timeoutMs: 120 }), /timeout/);
  assert.ok(Date.now() - t0 < 1500);
});

test('loadRoundHistory returns null on an empty table and throws on a DB error', async () => {
  assert.equal(await loadRoundHistory(fakeAdmin(Promise.resolve({ data: [], error: null }))), null);
  await assert.rejects(loadRoundHistory(fakeAdmin(Promise.resolve({ data: null, error: { message: 'boom' } }))), /boom/);
});

// ── Waking up: the room opens on time and its record still lands ─────────────
import { resumeRoom } from '../src/attach.js';
import { RoundEngine } from '../src/roundEngine.js';
import { DemoWallet } from '../src/wallet.js';

// A database that answers each query with the next scripted reply.
function scriptedAdmin(replies) {
  const calls = [];
  return {
    calls,
    from(table) {
      const call = { table, filters: [] };
      calls.push(call);
      const reply = replies[Math.min(calls.length, replies.length) - 1];
      const q = {
        select: () => q,
        lt: (col, value) => {
          call.filters.push(['lt', col, value]);
          return q;
        },
        order: () => q,
        limit: () => reply(),
      };
      return q;
    },
  };
}
const rows = (...pairs) => Promise.resolve({ data: pairs.map(([id, cp]) => ({ id, crash_point: cp })), error: null });
const silent = { log() {}, error() {} };
// The real engine, with the round loop replaced by a counter: no timers.
function idleEngine() {
  const e = new RoundEngine(new DemoWallet(1000));
  e.starts = 0;
  e.start = () => {
    e.starts += 1;
    e.phase = 'betting';
    e.roundId += 1;
  };
  return e;
}

test('resumeRoom: a quick record is restored before the first round', async () => {
  const admin = scriptedAdmin([() => rows([2706, 1.04], [2705, '2.62'])]);
  const e = idleEngine();
  await resumeRoom(e, admin, { bootWaitMs: 1000, logger: silent });
  assert.equal(e.starts, 1);
  assert.equal(e.roundId, 2707, 'the first round continues the record');
  assert.deepEqual(e.history.map((h) => h.roundId), [2706, 2705]);
  assert.equal(admin.calls[0].filters[0][1], 'ended_at', 'only rounds that ended before this process started');
});

test('resumeRoom: a slow record no longer holds the room, it lands under the live strip', async () => {
  let release;
  const admin = scriptedAdmin([() => new Promise((r) => { release = r; })]);
  const e = idleEngine();
  const pushed = [];
  const done = resumeRoom(e, admin, { bootWaitMs: 40, logger: silent, onBackfill: (h) => pushed.push(h) });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(e.starts, 1, 'the room opened on time, without its record');
  e.history = [{ roundId: 1, crashPoint: 1.8 }]; // a round played meanwhile
  release({ data: [{ id: 2706, crash_point: 1.04 }], error: null });
  await done;
  assert.equal(e.starts, 1, 'started exactly once');
  assert.deepEqual(e.history.map((h) => h.roundId), [1, 2706]);
  assert.equal(pushed.length, 1, 'players already in the room get the strip again');
});

test('resumeRoom: a failed record opens the room at once and is asked for again', async () => {
  const admin = scriptedAdmin([
    () => Promise.resolve({ data: null, error: { message: 'boom' } }),
    () => rows([2706, 1.04]),
  ]);
  const e = idleEngine();
  const keepAlive = setTimeout(() => {}, 2000); // the retry timer is unref'd on purpose
  const pushed = await new Promise((resolve) => {
    resumeRoom(e, admin, { bootWaitMs: 1000, retryDelaysMs: [30], logger: silent, onBackfill: resolve });
  });
  clearTimeout(keepAlive);
  assert.equal(e.starts, 1);
  assert.deepEqual(pushed.map((h) => h.roundId), [2706]);
  assert.equal(admin.calls.length, 2);
});

test('resumeRoom: a record that cannot be applied never takes the server down', async () => {
  const admin = scriptedAdmin([() => rows([2706, 1.04])]);
  const e = idleEngine();
  e.restore = () => {
    throw new Error('bad row');
  };
  const errors = [];
  await resumeRoom(e, admin, { bootWaitMs: 1000, retryDelaysMs: [], logger: { log() {}, error: (m) => errors.push(m) } });
  assert.equal(e.starts, 1, 'the room still opens');
  assert.match(errors[0], /bad row.*giving up/);
});
