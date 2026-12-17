import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DemoWallet } from '../src/wallet.js';
import { RoundEngine, multiplierAt, timeToReach } from '../src/roundEngine.js';
import { getCrashPoint } from '@pillarpayout/engine';

// Set up a round in "betting" without timers, so settlement is deterministic.
// `opts` are forwarded to the engine (e.g. maxWinMult / maxRoundExposure caps).
function bettingEngine(startBalance = 1000, opts = {}) {
  const w = new DemoWallet(startBalance);
  const e = new RoundEngine(w, opts);
  e.phase = 'betting';
  e.roundId = 1;
  e.serverSeed = 'server';
  e.serverSeedHash = 'hash';
  return { w, e };
}

test('multiplier starts at 1.0 and accelerates', () => {
  assert.equal(multiplierAt(0), 1);
  assert.ok(multiplierAt(1000) > 1);
  assert.ok(multiplierAt(2000) - multiplierAt(1000) > multiplierAt(1000) - multiplierAt(0));
});

test('timeToReach inverts multiplierAt', () => {
  const ms = timeToReach(2);
  assert.ok(Math.abs(multiplierAt(ms) - 2) < 1e-6);
});

test('winning cash-out credits floor(bet * multiplier)', async () => {
  const { w, e } = bettingEngine(1000);
  await e.placeBet('u1', 100, {});
  assert.equal(w.get('u1'), 900);
  // Enter running with a high crash so a 2x cash-out is safe.
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 5.0;
  e.startTime = Date.now() - timeToReach(2.0);
  const r = e.cashOut('u1');
  assert.ok(r.multiplier >= 1.98 && r.multiplier <= 2.02, `multiplier ${r.multiplier}`);
  assert.equal(w.get('u1'), 900 + Math.floor(100 * r.multiplier));
});

test('cannot cash out past the crash point', async () => {
  const { e } = bettingEngine(1000);
  await e.placeBet('u1', 100, {});
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 1.5;
  e.startTime = Date.now() - timeToReach(3.0); // well past 1.5x
  assert.throws(() => e.cashOut('u1'), /Too late/);
});

test('a lost bet stays debited (no refund on crash)', async () => {
  const { w, e } = bettingEngine(1000);
  await e.placeBet('u1', 250, {});
  assert.equal(w.get('u1'), 750);
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 1.2;
  e.startTime = Date.now() - timeToReach(2.0);
  e._crash();
  e.stop(); // _crash() arms the next-round timer; stop it so the test process exits
  assert.equal(w.get('u1'), 750); // lost, not refunded
});

test('rejects out-of-limit bets and double bets', async () => {
  const { e } = bettingEngine(1000);
  await assert.rejects(() => e.placeBet('u1', 5, {}), /between/);
  await e.placeBet('u1', 100, {});
  await assert.rejects(() => e.placeBet('u1', 100, {}), /Already/);
});

test('per-win multiplier cap (MAX_WIN_MULT) clamps a huge cash-out', async () => {
  // Disclosed per-win ceiling of 1.5x, well below the round's 5x crash point.
  const { w, e } = bettingEngine(1000, { maxWinMult: 1.5 });
  await e.placeBet('u1', 100, {});
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 5.0;
  e.startTime = Date.now() - timeToReach(3.0); // live ~3x, above the cap
  const r = e.cashOut('u1');
  assert.equal(r.multiplier, 1.5, 'multiplier clamped to the disclosed ceiling');
  assert.equal(r.payout, 150);
  assert.equal(w.get('u1'), 900 + 150);
});

test('per-round exposure guard caps AGGREGATE payouts (whale protection)', async () => {
  // Budget only covers 300 of settlement across the whole round.
  const { w, e } = bettingEngine(10000, { maxRoundExposure: 300 });
  await e.placeBet('u1', 100, {});
  await e.placeBet('u2', 100, {});
  await e.placeBet('u3', 100, {});
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 5.0;
  e.startTime = Date.now() - timeToReach(2.0); // each cash-out worth ~200

  const r1 = e.cashOut('u1'); // 200 <= 300 budget -> full
  assert.equal(r1.payout, 200);
  assert.equal(r1.capped, false);

  const r2 = e.cashOut('u2'); // wants 200, only 100 budget left -> clamped
  assert.equal(r2.payout, 100);
  assert.equal(r2.capped, true);

  const r3 = e.cashOut('u3'); // budget exhausted -> 0, still provably a "win"
  assert.equal(r3.payout, 0);
  assert.equal(r3.capped, true);

  // Aggregate settled never exceeds the disclosed cap.
  assert.equal(e.roundExposure, 300);
  // u1 debited 100 then paid 200; u2 debited 100 then paid 100; u3 debited 100, paid 0.
  assert.equal(w.get('u1'), 10000 - 100 + 200);
  assert.equal(w.get('u2'), 10000 - 100 + 100);
  assert.equal(w.get('u3'), 10000 - 100 + 0);
});

test('cannot bet once running, cannot cash out while betting', async () => {
  const { e } = bettingEngine(1000);
  await e.placeBet('u1', 100, {});
  assert.throws(() => e.cashOut('u1'), /not running/);
  e.phase = 'running';
  e.crashPoint = 5;
  e.startTime = Date.now();
  await assert.rejects(() => e.placeBet('u2', 100, {}), /closed/);
});

// ── Security fix 1: the awaited, authoritative bet debit ─────────────────────

test('a bet whose wallet debit FAILS is rejected and never enters the round', async () => {
  // A wallet whose debit rejects (insufficient funds / racing withdrawal / DB error).
  const wallet = {
    _bal: new Map([['u1', 1000]]),
    get(u) { return this._bal.get(u) ?? 0; },
    async debit() { throw new Error('insufficient_funds'); },
    credit(u, a) { this._bal.set(u, this.get(u) + a); return this.get(u); },
  };
  const e = new RoundEngine(wallet);
  e.phase = 'betting';
  e.roundId = 1;
  e.serverSeed = 'server';
  e.serverSeedHash = 'hash';

  await assert.rejects(() => e.placeBet('u1', 100, {}), /insufficient_funds/);
  assert.equal(e.bets.has('u1'), false, 'a failed-debit bet must not be entered');

  // The round runs; because the bet never entered, a cash-out finds nothing —
  // so a payout can never settle on a stake the wallet did not collect.
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 5;
  e.startTime = Date.now();
  assert.throws(() => e.cashOut('u1'), /No active bet/);
});

test('the bet is only accepted AFTER the async debit resolves (authoritative)', async () => {
  // An async wallet that resolves the debit on the next microtask.
  const wallet = {
    _bal: new Map([['u1', 1000]]),
    get(u) { return this._bal.get(u) ?? 0; },
    async debit(u, a) {
      await Promise.resolve();
      if (this.get(u) < a) throw new Error('Insufficient balance');
      this._bal.set(u, this.get(u) - a);
      return this.get(u);
    },
    credit(u, a) { this._bal.set(u, this.get(u) + a); return this.get(u); },
  };
  const e = new RoundEngine(wallet);
  e.phase = 'betting';
  e.roundId = 1;
  const r = await e.placeBet('u1', 100, {});
  assert.equal(r.balance, 900, 'balance reflects the committed debit');
  const bet = e.bets.get('u1');
  assert.ok(bet && bet.pending === false, 'the accepted bet is confirmed, not pending');
});

// ── Security fix 2: genuine client seed (anti-grind provable fairness) ───────

test('bets require a genuine client seed when enforced (prod anti-grind)', async () => {
  const e = new RoundEngine(new DemoWallet(1000), { requireClientSeed: true });
  e.phase = 'betting';
  e.roundId = 1;
  e.serverSeed = 'server';
  e.serverSeedHash = 'hash';

  // No client seed -> rejected, and NOT entered (so no seed-less round exists).
  await assert.rejects(() => e.placeBet('u1', 100, {}), /client seed/i);
  assert.equal(e.bets.has('u1'), false);

  // With a genuine per-player seed -> accepted.
  await e.placeBet('u1', 100, { clientSeed: 'player-entropy-abc' });
  assert.equal(e.bets.has('u1'), true);
});

test('crash point cannot be derived from the old server-predictable seed', async () => {
  // The locked round seed is a function of REAL player entropy — never the
  // predictable `public:<roundId>` value the server knows at commit time.
  const e = new RoundEngine(new DemoWallet(1000));
  e.phase = 'betting';
  e.roundId = 7;
  e.serverSeed = 'server';
  e.serverSeedHash = 'hash';
  await e.placeBet('u1', 100, { clientSeed: 'seed-A' });

  const locked = e._lockClientSeed();
  const predictable = crypto.createHash('sha256').update(`public:${e.roundId}`).digest('hex');
  assert.notEqual(locked, predictable, 'must not use the server-predictable fallback');

  // Deterministic in the player's entropy (verifier == generator holds).
  const expected = crypto.createHash('sha256').update('seed-A').digest('hex');
  assert.equal(locked, expected);

  // A zero-bet round still avoids the predictable public seed (per-process entropy).
  const empty = new RoundEngine(new DemoWallet(1000));
  empty.roundId = 7;
  assert.notEqual(empty._lockClientSeed(), predictable);
});

// ── Restart continuity (a sleeping host must not wake as an empty room) ──────
test('restore() resumes history and the round counter before the first round', () => {
  const e = new RoundEngine(new DemoWallet(1000));
  const ok = e.restore({
    history: [{ roundId: 2493, crashPoint: 1 }, { roundId: 2492, crashPoint: '3.65' }],
    lastRoundId: 2493,
  });
  assert.equal(ok, true);
  assert.deepEqual(e.history, [{ roundId: 2493, crashPoint: 1 }, { roundId: 2492, crashPoint: 3.65 }]);
  assert.equal(e.roundId, 2493);
  e._enterBetting();
  clearTimeout(e._timer);
  assert.equal(e.roundId, 2494, 'the next round continues the persisted numbering');
});

test('restore() refuses once a round has started — it never rewrites a live room', () => {
  const { e } = bettingEngine(1000);
  const before = e.roundId;
  assert.equal(e.restore({ history: [{ roundId: 9, crashPoint: 2 }], lastRoundId: 9 }), false);
  assert.equal(e.roundId, before);
  assert.deepEqual(e.history, []);
});

test('restore() drops junk rows instead of showing them', () => {
  const e = new RoundEngine(new DemoWallet(1000));
  e.restore({ history: [{ roundId: 5, crashPoint: 0.5 }, { roundId: 'x', crashPoint: 2 }, { roundId: 4, crashPoint: 2.5 }], lastRoundId: 5 });
  assert.deepEqual(e.history, [{ roundId: 4, crashPoint: 2.5 }]);
});

// The record arrived after the room opened: it goes UNDER the live strip.
test('backfill() slips persisted rounds under the live strip, never twice', () => {
  const e = new RoundEngine(new DemoWallet(1000));
  e.history = [{ roundId: 2, crashPoint: 1.4 }, { roundId: 1, crashPoint: 3 }];
  const changed = e.backfill([
    { roundId: 2706, crashPoint: 1.04 },
    { roundId: 2705, crashPoint: '2.62' },
    { roundId: 2, crashPoint: 9 },
    { roundId: 'x', crashPoint: 2 },
  ]);
  assert.equal(changed, true);
  assert.deepEqual(e.history, [
    { roundId: 2, crashPoint: 1.4 },
    { roundId: 1, crashPoint: 3 },
    { roundId: 2706, crashPoint: 1.04 },
    { roundId: 2705, crashPoint: 2.62 },
  ]);
  assert.equal(e.backfill([{ roundId: 2706, crashPoint: 1.04 }]), false, 'nothing new, nothing changes');
});

test('backfill() keeps the strip at 50 rounds', () => {
  const e = new RoundEngine(new DemoWallet(1000));
  e.history = Array.from({ length: 48 }, (_, i) => ({ roundId: 48 - i, crashPoint: 2 }));
  e.backfill(Array.from({ length: 10 }, (_, i) => ({ roundId: 1000 - i, crashPoint: 1.5 })));
  assert.equal(e.history.length, 50);
  assert.deepEqual(e.history.slice(-2).map((h) => h.roundId), [1000, 999]);
});

// ── The number on the tower is the record's number ──────────────────────────
test('recordedAs() in the pause after a round: the next round carries the record number', () => {
  const e = new RoundEngine(new DemoWallet(1000));
  e.roundId = 1;
  e.phase = 'crashed';
  e.history = [{ roundId: 1, crashPoint: 2.2 }];
  assert.equal(e.recordedAs(1, 2710), true);
  assert.deepEqual(e.history, [{ roundId: 2710, crashPoint: 2.2 }]);
  e._enterBetting();
  clearTimeout(e._timer);
  assert.equal(e.roundId, 2711);
});

test('recordedAs() never renumbers a round in progress (its number is the fairness nonce)', () => {
  const { e } = bettingEngine(1000);
  e.roundId = 2; // round 2 is taking bets; round 1's record lands late
  e.history = [{ roundId: 1, crashPoint: 1.3 }];
  assert.equal(e.recordedAs(1, 2710), false);
  assert.equal(e.roundId, 2);
  assert.deepEqual(e.history, [{ roundId: 2710, crashPoint: 1.3 }], 'the finished round is still relabelled');
});

test('recordedAs() moves the counter forward only and ignores junk', () => {
  const e = new RoundEngine(new DemoWallet(1000));
  e.roundId = 2711;
  e.phase = 'crashed';
  e.history = [{ roundId: 2711, crashPoint: 1.1 }];
  assert.equal(e.recordedAs(2711, 2709), false);
  assert.equal(e.roundId, 2711, 'never backwards: the room never shows a number twice');
  for (const junk of ['x', 0, -4, null, 2711]) assert.equal(e.recordedAs(2711, junk), false);
  assert.equal(e.roundId, 2711);
});

test('a renumbered round still verifies: its nonce is the number shown', () => {
  const e = new RoundEngine(new DemoWallet(1000));
  e.roundId = 1;
  e.phase = 'crashed';
  e.recordedAs(1, 2710);
  e._enterBetting();
  clearTimeout(e._timer);
  e._enterRunning();
  clearInterval(e._tick);
  let reveal;
  e.on('crashed', (r) => { reveal = r; });
  e._crash();
  clearTimeout(e._timer);
  assert.equal(reveal.roundId, 2711);
  assert.equal(reveal.nonce, 2711);
  const again = getCrashPoint({
    serverSeed: reveal.serverSeed,
    clientSeed: reveal.clientSeed,
    nonce: reveal.nonce,
    houseEdge: e.houseEdge,
    maxMultiplier: e.maxMultiplier,
  });
  assert.equal(again, reveal.crashPoint);
});

// ── Server-side auto cash-out (the player's stop survives a sleeping phone) ──
import { normalizeAutoCashout } from '../src/roundEngine.js';

function runningAt(e, crash, mult) {
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = crash;
  e.startTime = Date.now() - timeToReach(mult);
}

test('auto cash-out settles at EXACTLY the target, on the server tick', async () => {
  const { w, e } = bettingEngine(1000);
  await e.placeBet('u1', 100, { autoCashout: 2 });
  const seen = [];
  e.on('cashout', (d) => seen.push(d));
  runningAt(e, 5, 2.37); // the tick overshoots the target
  e._onTick();
  clearInterval(e._tick);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].multiplier, 2, 'paid at the target, not at the overshoot');
  assert.equal(seen[0].auto, true);
  assert.equal(w.get('u1'), 900 + 200);
});

test('auto target above the crash point loses (no cash-out)', async () => {
  const { w, e } = bettingEngine(1000);
  await e.placeBet('u1', 100, { autoCashout: 2 });
  runningAt(e, 1.5, 1.6); // tower fell at 1.5
  e._onTick();
  clearTimeout(e._timer);
  assert.equal(e.bets.get('u1').cashedOut, false);
  assert.equal(w.get('u1'), 900);
});

test('a target reached between the last tick and the crash is still paid', async () => {
  const { w, e } = bettingEngine(1000);
  await e.placeBet('u1', 100, { autoCashout: 2.5 });
  runningAt(e, 3, 3.4); // this tick lands past the crash; 2.5 was passed before 3
  e._onTick();
  clearTimeout(e._timer);
  assert.equal(e.bets.get('u1').cashedOut, true);
  assert.equal(w.get('u1'), 900 + 250);
  assert.equal(e.phase, 'crashed');
});

test('target equal to the crash point loses — strictly below, like a manual cash-out', async () => {
  const { w, e } = bettingEngine(1000);
  await e.placeBet('u1', 100, { autoCashout: 2 });
  runningAt(e, 2, 2.1);
  e._onTick();
  clearTimeout(e._timer);
  assert.equal(w.get('u1'), 900);
});

test('manual cash-out first, then the auto target: paid once, never twice', async () => {
  const { w, e } = bettingEngine(1000);
  await e.placeBet('u1', 100, { autoCashout: 3 });
  runningAt(e, 10, 1.5);
  e.cashOut('u1');
  const after = w.get('u1');
  runningAt(e, 10, 3.5);
  e._onTick();
  clearInterval(e._tick);
  assert.equal(w.get('u1'), after, 'no second settlement');
});

test('normalizeAutoCashout keeps sane targets and drops junk', () => {
  assert.equal(normalizeAutoCashout(2), 2);
  assert.equal(normalizeAutoCashout('1.555'), 1.55);
  assert.equal(normalizeAutoCashout(1), null);
  assert.equal(normalizeAutoCashout(-3), null);
  assert.equal(normalizeAutoCashout('abc'), null);
  assert.equal(normalizeAutoCashout(Infinity), null);
  assert.equal(normalizeAutoCashout(null), null);
  assert.equal(normalizeAutoCashout(50000, 10000), 10000, 'capped at the disclosed per-win ceiling');
});
