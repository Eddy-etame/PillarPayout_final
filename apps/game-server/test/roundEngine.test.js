import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DemoWallet } from '../src/wallet.js';
import { RoundEngine, multiplierAt, timeToReach } from '../src/roundEngine.js';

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

test('winning cash-out credits floor(bet * multiplier)', () => {
  const { w, e } = bettingEngine(1000);
  e.placeBet('u1', 100, {});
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

test('cannot cash out past the crash point', () => {
  const { e } = bettingEngine(1000);
  e.placeBet('u1', 100, {});
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 1.5;
  e.startTime = Date.now() - timeToReach(3.0); // well past 1.5x
  assert.throws(() => e.cashOut('u1'), /Too late/);
});

test('a lost bet stays debited (no refund on crash)', () => {
  const { w, e } = bettingEngine(1000);
  e.placeBet('u1', 250, {});
  assert.equal(w.get('u1'), 750);
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 1.2;
  e.startTime = Date.now() - timeToReach(2.0);
  e._crash();
  e.stop(); // _crash() arms the next-round timer; stop it so the test process exits
  assert.equal(w.get('u1'), 750); // lost, not refunded
});

test('rejects out-of-limit bets and double bets', () => {
  const { e } = bettingEngine(1000);
  assert.throws(() => e.placeBet('u1', 5, {}), /between/);
  e.placeBet('u1', 100, {});
  assert.throws(() => e.placeBet('u1', 100, {}), /Already/);
});

test('per-win multiplier cap (MAX_WIN_MULT) clamps a huge cash-out', () => {
  // Disclosed per-win ceiling of 1.5x, well below the round's 5x crash point.
  const { w, e } = bettingEngine(1000, { maxWinMult: 1.5 });
  e.placeBet('u1', 100, {});
  e.phase = 'running';
  e.clientSeed = 'c';
  e.crashPoint = 5.0;
  e.startTime = Date.now() - timeToReach(3.0); // live ~3x, above the cap
  const r = e.cashOut('u1');
  assert.equal(r.multiplier, 1.5, 'multiplier clamped to the disclosed ceiling');
  assert.equal(r.payout, 150);
  assert.equal(w.get('u1'), 900 + 150);
});

test('per-round exposure guard caps AGGREGATE payouts (whale protection)', () => {
  // Budget only covers 300 of settlement across the whole round.
  const { w, e } = bettingEngine(10000, { maxRoundExposure: 300 });
  e.placeBet('u1', 100, {});
  e.placeBet('u2', 100, {});
  e.placeBet('u3', 100, {});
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

test('cannot bet once running, cannot cash out while betting', () => {
  const { e } = bettingEngine(1000);
  e.placeBet('u1', 100, {});
  assert.throws(() => e.cashOut('u1'), /not running/);
  e.phase = 'running';
  e.crashPoint = 5;
  e.startTime = Date.now();
  assert.throws(() => e.placeBet('u2', 100, {}), /closed/);
});
