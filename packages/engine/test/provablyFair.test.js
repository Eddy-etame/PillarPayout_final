import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateServerSeed,
  hashServerSeed,
  getFloat,
  getCrashPoint,
  crashPointFromFloat,
  verifyRound,
  MAX_MULTIPLIER,
} from '../src/index.js';

test('is deterministic for identical inputs', () => {
  const args = { serverSeed: 'server-abc', clientSeed: 'client-xyz', nonce: 42 };
  assert.equal(getCrashPoint(args), getCrashPoint(args));
});

test('commit-reveal: revealed seed verifies against the published hash', () => {
  const serverSeed = generateServerSeed();
  const serverSeedHash = hashServerSeed(serverSeed);
  const res = verifyRound({ serverSeed, serverSeedHash, clientSeed: 'player-seed', nonce: 7 });
  assert.equal(res.commitmentValid, true);
  // A tampered seed must fail the commitment.
  const bad = verifyRound({ serverSeed: serverSeed + '0', serverSeedHash, clientSeed: 'player-seed', nonce: 7 });
  assert.equal(bad.commitmentValid, false);
});

test('verifier reproduces the exact server-side crash point', () => {
  const serverSeed = generateServerSeed();
  const clientSeed = 'abc123';
  const nonce = 99;
  const server = getCrashPoint({ serverSeed, clientSeed, nonce });
  const player = verifyRound({ serverSeed, clientSeed, nonce }).crashPoint;
  assert.equal(server, player);
});

test('crash point is always within [1.00, MAX_MULTIPLIER]', () => {
  const serverSeed = generateServerSeed();
  for (let nonce = 0; nonce < 20000; nonce++) {
    const c = getCrashPoint({ serverSeed, clientSeed: 'c', nonce });
    assert.ok(c >= 1.0 && c <= MAX_MULTIPLIER, `out of range: ${c}`);
  }
});

test('rejects an out-of-range house edge', () => {
  assert.throws(() => crashPointFromFloat(0.5, 1.5));
  assert.throws(() => crashPointFromFloat(0.5, -0.1));
});

test('EMPIRICAL: instant-bust rate ≈ house edge', () => {
  const edge = 0.10;
  const N = 400000;
  const serverSeed = 'monte-carlo-seed';
  let busts = 0;
  for (let n = 0; n < N; n++) {
    if (getCrashPoint({ serverSeed, clientSeed: 'c', nonce: n, houseEdge: edge }) === 1.0) busts++;
  }
  const rate = busts / N;
  assert.ok(Math.abs(rate - edge) < 0.01, `instant-bust rate ${rate.toFixed(4)} vs edge ${edge}`);
});

test('EMPIRICAL: RTP ≈ (1 - house edge) for a fixed 2x cash-out', () => {
  const edge = 0.10;
  const target = 2.0;
  const N = 400000;
  const serverSeed = 'rtp-seed';
  let wagered = 0;
  let returned = 0;
  for (let n = 0; n < N; n++) {
    const c = getCrashPoint({ serverSeed, clientSeed: 'c', nonce: n, houseEdge: edge });
    wagered += 1;
    if (c >= target) returned += target;
  }
  const rtp = returned / wagered;
  assert.ok(Math.abs(rtp - (1 - edge)) < 0.02, `RTP ${rtp.toFixed(4)} vs target ${(1 - edge).toFixed(4)}`);
});

test('house edge is a real dial: 5% pays back more than 15%', () => {
  const N = 200000;
  const serverSeed = 'dial-seed';
  const rtpAt = (edge) => {
    let w = 0, r = 0;
    for (let n = 0; n < N; n++) {
      const c = getCrashPoint({ serverSeed, clientSeed: 'c', nonce: n, houseEdge: edge });
      w += 1;
      if (c >= 2.0) r += 2.0;
    }
    return r / w;
  };
  assert.ok(rtpAt(0.05) > rtpAt(0.15), 'lower edge must return more to players');
});
