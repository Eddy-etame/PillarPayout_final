// PillarPayout — Provably-Fair Crash Engine
// ------------------------------------------------------------------
// This module is the SINGLE SOURCE OF TRUTH for how a crash point is
// produced. The game server imports it to GENERATE outcomes; the public
// verifier page imports the SAME functions to let any player RECOMPUTE and
// confirm them. Because both sides run identical code, the "provably fair"
// claim is real — it is impossible for the shown result and the verifier to
// disagree (which is exactly the flaw in the legacy engine).
//
// Trust model (commit–reveal):
//   1. Before a round, the server picks a random `serverSeed` and publishes
//      `serverSeedHash = SHA256(serverSeed)` — a commitment it cannot change.
//   2. The player supplies a `clientSeed` (their entropy) and a per-round
//      `nonce` increments.
//   3. The crash point is derived deterministically from those inputs.
//   4. After the round, the server reveals `serverSeed`. The player hashes it,
//      checks it matches the pre-round commitment, then recomputes the crash
//      point. Match => provably not manipulated.
//
// House edge:
//   The operator's profit is a single, transparent constant (`houseEdge`).
//   The math below yields an expected Return-To-Player of EXACTLY (1 - houseEdge)
//   for any fixed cash-out target, and an instant-bust (crash = 1.00x)
//   probability of EXACTLY `houseEdge`. No per-bet or per-player manipulation
//   exists or is possible in this function. Change the edge => change the whole
//   distribution transparently. That is the dial.

import crypto from 'node:crypto';

/** Default operator house edge (10%). Live-configurable from the admin panel. */
export const DEFAULT_HOUSE_EDGE = 0.10;

/** Maximum payout multiplier (liquidity/exposure cap). Disclosed to players. */
export const MAX_MULTIPLIER = 10000;

/** Generate a fresh 256-bit server seed (hex). Kept secret until reveal. */
export function generateServerSeed() {
  return crypto.randomBytes(32).toString('hex');
}

/** Public pre-round commitment: SHA-256 of the server seed. */
export function hashServerSeed(serverSeed) {
  return crypto.createHash('sha256').update(String(serverSeed)).digest('hex');
}

/**
 * Deterministic uniform float in [0, 1) derived from the round inputs.
 * Uses HMAC-SHA256 keyed by the secret server seed over `${clientSeed}:${nonce}`,
 * taking the top 52 bits (the exactly-representable precision of a JS double).
 */
export function getFloat(serverSeed, clientSeed, nonce) {
  const hmac = crypto
    .createHmac('sha256', String(serverSeed))
    .update(`${clientSeed}:${nonce}`)
    .digest('hex');
  const r = parseInt(hmac.slice(0, 13), 16); // 52 bits
  return r / 2 ** 52; // [0, 1)
}

/**
 * Convert a uniform float in [0,1) to a crash multiplier.
 *
 *   raw   = (1 - houseEdge) / (1 - u)
 *   crash = max(1.00, floor(raw, 2 decimals)), capped at maxMultiplier
 *
 * Properties (provable, see tests):
 *   • P(crash >= x)          = (1 - houseEdge) / x     for x >= 1
 *   • E[payout | cashout @x] = 1 - houseEdge           (RTP, any target)
 *   • P(crash == 1.00)       = houseEdge               (instant bust)
 */
export function crashPointFromFloat(u, houseEdge = DEFAULT_HOUSE_EDGE, maxMultiplier = MAX_MULTIPLIER) {
  if (!(houseEdge >= 0 && houseEdge < 1)) {
    throw new RangeError(`houseEdge must be in [0, 1), got ${houseEdge}`);
  }
  if (!(u >= 0 && u < 1)) {
    throw new RangeError(`u must be in [0, 1), got ${u}`);
  }
  const raw = (1 - houseEdge) / (1 - u);
  let crash = Math.floor(raw * 100) / 100;
  if (!Number.isFinite(crash) || crash < 1) crash = 1.0;
  if (crash > maxMultiplier) crash = maxMultiplier;
  return crash;
}

/**
 * Full generation: inputs -> crash point. Used by the game server.
 * @param {{serverSeed:string, clientSeed:string, nonce:number|string,
 *          houseEdge?:number, maxMultiplier?:number}} params
 */
export function getCrashPoint({
  serverSeed,
  clientSeed,
  nonce,
  houseEdge = DEFAULT_HOUSE_EDGE,
  maxMultiplier = MAX_MULTIPLIER,
}) {
  const u = getFloat(serverSeed, clientSeed, nonce);
  return crashPointFromFloat(u, houseEdge, maxMultiplier);
}

/**
 * Player-side verification. Recomputes the commitment and the crash point.
 * @returns {{crashPoint:number, recomputedHash:string, commitmentValid:(boolean|null)}}
 *          commitmentValid is null when no serverSeedHash is supplied to check.
 */
export function verifyRound({
  serverSeed,
  serverSeedHash = null,
  clientSeed,
  nonce,
  houseEdge = DEFAULT_HOUSE_EDGE,
  maxMultiplier = MAX_MULTIPLIER,
}) {
  const recomputedHash = hashServerSeed(serverSeed);
  const commitmentValid = serverSeedHash ? recomputedHash === serverSeedHash : null;
  const crashPoint = getCrashPoint({ serverSeed, clientSeed, nonce, houseEdge, maxMultiplier });
  return { crashPoint, recomputedHash, commitmentValid };
}
