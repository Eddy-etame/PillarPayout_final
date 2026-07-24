import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BONUS_DEFAULTS,
  wageringRequired,
  computeMatch,
  rollSignupCredit,
  applyWager,
  splitBet,
} from './math.js';

test('wagering target is 3x the grant', () => {
  assert.equal(wageringRequired(100), 300);
  assert.equal(wageringRequired(500), 1500);
});

test('deposit match: full budget honours +100% up to the cap', () => {
  const full = BONUS_DEFAULTS.houseFloat * BONUS_DEFAULTS.dailyBudgetRate; // 5000
  // Small deposit, budget full: matchPct ~= 100% (sqrt(1)=1), bonus == deposit.
  assert.equal(computeMatch({ deposit: 500, remaining: full }), 500);
  // Large deposit is clamped by the cap (1000 at full budget).
  assert.equal(computeMatch({ deposit: 100000, remaining: full }), 1000);
});

test('deposit match tapers down as the budget depletes', () => {
  const daily = 5000;
  const hi = computeMatch({ deposit: 100000, remaining: daily });        // cap ~1000
  const mid = computeMatch({ deposit: 100000, remaining: daily * 0.25 }); // tapered
  const empty = computeMatch({ deposit: 100000, remaining: 0 });          // auto-paused
  assert.ok(hi > mid, `expected ${hi} > ${mid}`);
  assert.ok(mid > 0);
  assert.equal(empty, 0);
});

test('deposit match never exceeds remaining budget', () => {
  const bonus = computeMatch({ deposit: 100000, remaining: 300 });
  assert.ok(bonus <= 300, `bonus ${bonus} must be <= remaining 300`);
});

test('deposit match scales up as the float grows', () => {
  const base = computeMatch({ deposit: 100000, remaining: 5000 });
  const big = computeMatch({
    deposit: 100000,
    remaining: 50000,
    settings: { houseFloat: 1000000 }, // 10x float -> 50k/day budget
  });
  assert.ok(big > base, `bigger float should give a bigger cap (${big} > ${base})`);
});

test('signup credit is luck-weighted and capped at 500', () => {
  assert.equal(rollSignupCredit(() => 0.0), 100); // < 0.80
  assert.equal(rollSignupCredit(() => 0.9), 250); // < 0.95
  assert.equal(rollSignupCredit(() => 0.99), 500); // else
  assert.equal(rollSignupCredit(() => 0.99, 300), 300); // cap applies
});

test('wagering: a bonus converts once 3x is cleared', () => {
  const grants = [{ id: 1, amount: 100, wageringRequired: 300, wagered: 0 }];
  let state = applyWager(grants, 200);
  assert.equal(state.converted.length, 0);
  assert.equal(state.grants[0].wagered, 200);
  state = applyWager(state.grants, 150); // total 350 >= 300
  assert.deepEqual(state.converted, [1]);
  assert.equal(state.grants[0].status, 'converted');
});

test('wagering applies to the oldest active grant first, overflow to the next', () => {
  const grants = [
    { id: 1, amount: 100, wageringRequired: 300, wagered: 250, status: 'active' },
    { id: 2, amount: 100, wageringRequired: 300, wagered: 0, status: 'active' },
  ];
  const state = applyWager(grants, 100); // 50 clears #1, 50 spills into #2
  assert.deepEqual(state.converted, [1]);
  assert.equal(state.grants[1].wagered, 50);
});

test('bet funding is real-first, then bonus', () => {
  assert.deepEqual(splitBet({ stake: 300, realBalance: 500, bonusBalance: 200 }), {
    realUse: 300,
    bonusUse: 0,
  });
  assert.deepEqual(splitBet({ stake: 300, realBalance: 100, bonusBalance: 500 }), {
    realUse: 100,
    bonusUse: 200,
  });
});
