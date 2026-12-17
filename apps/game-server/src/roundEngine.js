import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { generateServerSeed, hashServerSeed, getCrashPoint } from '@pillarpayout/engine';
import { config } from './config.js';

const round2 = (x) => Math.floor(x * 100) / 100;

// A player's auto cash-out target: a finite number, at least 1.01x, at most the
// disclosed per-win ceiling, kept to 2 decimals. Anything else means "none".
export function normalizeAutoCashout(v, maxWinMult = Infinity) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1.01) return null;
  return round2(Math.min(n, maxWinMult));
}

// How many finished rounds the room keeps for its public strip.
const HISTORY_MAX = 50;

// Persisted rounds as the strip shows them: numeric ids, real crash points
// (never below 1.00x), newest first. Junk rows are dropped, not displayed.
function cleanHistory(history) {
  return (Array.isArray(history) ? history : [])
    .map((h) => ({ roundId: Number(h?.roundId), crashPoint: Number(h?.crashPoint) }))
    .filter((h) => Number.isFinite(h.roundId) && Number.isFinite(h.crashPoint) && h.crashPoint >= 1)
    .slice(0, HISTORY_MAX);
}

/** Multiplier as a function of elapsed time. Exponential (accelerating) growth. */
export function multiplierAt(elapsedMs, growthRate = config.growthRate) {
  const t = Math.max(0, elapsedMs) / 1000;
  return Math.max(1, Math.exp(growthRate * t));
}

/** Inverse of multiplierAt — the elapsed ms at which a given multiplier is reached. */
export function timeToReach(multiplier, growthRate = config.growthRate) {
  return (Math.log(Math.max(1, multiplier)) / growthRate) * 1000;
}

/**
 * Authoritative crash round state machine.
 * Phases: betting -> running -> crashed -> (loop).
 * Emits: betting, running, tick, crashed, bet, bet:lost, cashout.
 *
 * Provably-fair grind protection:
 *   - serverSeedHash is committed at the START of betting (before any seeds).
 *   - the round clientSeed is derived from players' seeds and locked only when
 *     running begins — after the commitment — so the server cannot search for a
 *     favourable serverSeed.
 */
export class RoundEngine extends EventEmitter {
  constructor(wallet, opts = {}) {
    super();
    this.wallet = wallet;
    this.houseEdge = opts.houseEdge ?? config.houseEdge;
    this.maxMultiplier = opts.maxMultiplier ?? config.maxMultiplier;

    // Disclosed liquidity/exposure caps (see config.js). These bound only what
    // the house pays out — they never alter the crash point, so the round stays
    // provably fair and independently verifiable.
    this.maxWinMult = opts.maxWinMult ?? config.maxWinMult;
    this.maxRoundExposure = opts.maxRoundExposure ?? config.maxRoundExposure;
    this.roundExposure = 0; // aggregate payout settled in the current round

    // Provable-fairness: when enforced (production / real-money), every bet MUST
    // carry a genuine per-player client seed. Those seeds arrive AFTER the
    // serverSeedHash commit and are outside the server's control, so the server
    // cannot grind a favourable serverSeed. Off in local/demo so guests can play.
    this.requireClientSeed = opts.requireClientSeed ?? config.requireClientSeed;

    this.roundId = 0;
    this.phase = 'idle';
    this.bets = new Map(); // userId -> { amount, username, clientSeed, cashedOut, cashoutMultiplier }
    this.serverSeed = null;
    this.serverSeedHash = null;
    this.clientSeed = null;
    this.crashPoint = null;
    this.startTime = null;
    this.history = [];

    this._tick = null;
    this._timer = null;
    // Per-process random secret, used only as fallback entropy for zero-bet
    // rounds (see _lockClientSeed). Never revealed; carries no money exposure.
    this._entropy = crypto.randomBytes(16).toString('hex');
  }

  start() {
    this._enterBetting();
  }

  /**
   * Resume the room's public record after a restart — BEFORE the first round.
   *
   * A sleeping host (Render's free tier spins down when idle) used to wake with
   * an empty history and the counter back at "TOUR #1" while the database held
   * thousands of verified rounds: the room looked brand new, or broken. This
   * hands the engine the last persisted rounds so the strip and the counter
   * carry on. It touches no seed, no bet, no outcome — display continuity only.
   * Refused once rounds are running (it must never rewrite a live round).
   *
   * @param {{ history?: {roundId:number, crashPoint:number}[], lastRoundId?: number }} rec
   * @returns {boolean} true if applied
   */
  restore({ history = [], lastRoundId = 0 } = {}) {
    if (this.phase !== 'idle' || this.roundId !== 0) return false;
    this.history = cleanHistory(history);
    const last = Number(lastRoundId);
    if (Number.isFinite(last) && last > 0) this.roundId = Math.floor(last);
    return true;
  }

  /**
   * The same record, arriving after the room already opened (a cold database
   * answered late). The rounds played since the restart stay on top; the
   * persisted ones go underneath, oldest last, without duplicates. Display only.
   *
   * @param {{roundId:number, crashPoint:number}[]} history newest first
   * @returns {boolean} true if the strip changed
   */
  backfill(history = []) {
    const seen = new Set(this.history.map((h) => h.roundId));
    const older = cleanHistory(history).filter((h) => !seen.has(h.roundId));
    if (older.length === 0 || this.history.length >= HISTORY_MAX) return false;
    this.history = [...this.history, ...older].slice(0, HISTORY_MAX);
    return true;
  }

  /**
   * The audit trail wrote round `roundId` as database row `recordedId`.
   *
   * The number on the tower is the record's number, so a player who quotes
   * "tour #2711" to support, or looks it up, lands on that exact round. A
   * restart whose restore came too late, a gap in the database sequence, or two
   * instances overlapping during a deploy can make them drift; the next round
   * picks the record's numbering back up. Forward only, and only during the
   * pause between rounds: the round number is also the provably-fair nonce, so
   * a round in progress is never renumbered.
   *
   * @returns {boolean} true if the counter moved
   */
  recordedAs(roundId, recordedId) {
    const id = Math.floor(Number(recordedId));
    if (!Number.isFinite(id) || id <= 0 || id === roundId) return false;
    const entry = this.history.find((h) => h.roundId === roundId);
    if (entry && !this.history.some((h) => h.roundId === id)) entry.roundId = id;
    if (this.phase !== 'crashed' || this.roundId !== roundId || id < this.roundId) return false;
    this.roundId = id;
    return true;
  }

  stop() {
    clearInterval(this._tick);
    clearTimeout(this._timer);
    this.phase = 'idle';
  }

  _enterBetting() {
    this.roundId += 1;
    this.phase = 'betting';
    this.bets.clear();
    this.roundExposure = 0; // reset the per-round liquidity budget
    this.serverSeed = generateServerSeed();
    this.serverSeedHash = hashServerSeed(this.serverSeed); // COMMIT
    this.clientSeed = null;
    this.crashPoint = null;
    this.startTime = null;
    this.emit('betting', {
      roundId: this.roundId,
      serverSeedHash: this.serverSeedHash,
      bettingMs: config.bettingMs,
    });
    this._timer = setTimeout(() => this._enterRunning(), config.bettingMs);
  }

  _lockClientSeed() {
    // Combine the GENUINE per-player client seeds contributed by CONFIRMED bets
    // during betting. They arrive after the serverSeedHash commit, so the server
    // could not have predicted them when it chose serverSeed => no grind.
    const seeds = [...this.bets.values()]
      .filter((b) => !b.pending)
      .map((b) => b.clientSeed)
      .filter(Boolean)
      .sort();
    if (seeds.length) {
      return crypto.createHash('sha256').update(seeds.join('|')).digest('hex');
    }
    // No player entropy => a zero-stake round (no wager is exposed, so there is
    // no victim to grind against). We still refuse the old, purely
    // server-PREDICTABLE `public:<roundId>` seed: derive from a per-process
    // random secret an outside observer cannot reproduce.
    return crypto.createHash('sha256').update(`${this._entropy}:${this.roundId}`).digest('hex');
  }

  _enterRunning() {
    this.phase = 'running';
    this.clientSeed = this._lockClientSeed(); // locked AFTER commit
    this.crashPoint = getCrashPoint({
      serverSeed: this.serverSeed,
      clientSeed: this.clientSeed,
      nonce: this.roundId,
      houseEdge: this.houseEdge,
      maxMultiplier: this.maxMultiplier,
    });
    this.startTime = Date.now();
    this.emit('running', { roundId: this.roundId });
    this._tick = setInterval(() => this._onTick(), config.tickMs);
  }

  _onTick() {
    const elapsed = Date.now() - this.startTime;
    const m = multiplierAt(elapsed);
    // SERVER-SIDE AUTO CASH-OUT, settled BEFORE the crash check: a target the
    // tower reached between the previous tick and the fall was reached before
    // the fall, so it is paid. It used to live only in the browser — a phone
    // that slept or a dropped socket silently lost the player's stop.
    this._settleAutoCashouts(Math.min(m, this.crashPoint));
    if (m >= this.crashPoint) {
      this._crash();
      return;
    }
    this.emit('tick', { roundId: this.roundId, multiplier: round2(m) });
  }

  _crash() {
    clearInterval(this._tick);
    this.phase = 'crashed';
    for (const [userId, bet] of this.bets) {
      if (bet.pending) continue; // unconfirmed stake — refunded when its debit resolves
      if (!bet.cashedOut) this.emit('bet:lost', { userId, amount: bet.amount, roundId: this.roundId });
    }
    const reveal = {
      roundId: this.roundId,
      crashPoint: this.crashPoint,
      serverSeed: this.serverSeed,
      serverSeedHash: this.serverSeedHash,
      clientSeed: this.clientSeed,
      nonce: this.roundId,
    };
    this.history.unshift({ roundId: this.roundId, crashPoint: this.crashPoint });
    this.history = this.history.slice(0, HISTORY_MAX);
    this.emit('crashed', reveal);
    this._timer = setTimeout(() => this._enterBetting(), config.crashPauseMs);
  }

  _settleAutoCashouts(reached) {
    for (const [userId, bet] of this.bets) {
      if (bet.pending || bet.cashedOut || !bet.autoCashout) continue;
      // Strictly below the crash point — same rule as a manual cash-out.
      if (bet.autoCashout <= reached && bet.autoCashout < this.crashPoint) {
        this._settle(userId, bet, bet.autoCashout, { auto: true });
      }
    }
  }

  async placeBet(userId, amount, { username, clientSeed, autoCashout } = {}) {
    if (this.phase !== 'betting') throw new Error('Betting is closed');
    if (this.bets.has(userId)) throw new Error('Already placed a bet this round');
    if (!(amount >= config.minBet && amount <= config.maxBet)) {
      throw new Error(`Bet must be between ${config.minBet} and ${config.maxBet}`);
    }
    // Genuine per-player entropy is mandatory on the real-money book (anti-grind).
    const seed = clientSeed ? String(clientSeed).slice(0, 128) : null;
    if (this.requireClientSeed && !seed) throw new Error('A client seed is required');

    // Reserve the slot SYNCHRONOUSLY (before any await) so a concurrent bet from
    // the same user can't slip past the has()-guard and double-debit while the
    // authoritative debit is in flight. Marked pending until the DB confirms.
    const round = this.roundId;
    this.bets.set(userId, {
      amount,
      username: username || userId,
      clientSeed: seed,
      autoCashout: normalizeAutoCashout(autoCashout, this.maxWinMult),
      cashedOut: false,
      pending: true,
    });

    // AUTHORITATIVE + AWAITED debit. The bet is accepted only after the stake is
    // actually collected. A failed debit (insufficient funds, a racing web
    // withdrawal, a DB error) rejects the bet — it never enters the round, so a
    // payout can never settle on a stake the ledger did not collect.
    try {
      await this.wallet.debit(userId, amount);
    } catch (e) {
      this.bets.delete(userId);
      throw e;
    }

    // The debit committed while we were awaiting; make sure the round didn't move
    // on underneath us. If it did, the bet can't play — refund the collected stake.
    if (this.phase !== 'betting' || this.roundId !== round || !this.bets.has(userId)) {
      this.bets.delete(userId);
      this.wallet.credit(userId, amount);
      throw new Error('Betting is closed');
    }

    this.bets.get(userId).pending = false;
    this.emit('bet', { userId, username: username || userId, amount, roundId: this.roundId });
    return { balance: this.wallet.get(userId), roundId: this.roundId };
  }

  cashOut(userId) {
    if (this.phase !== 'running') throw new Error('Round is not running');
    const bet = this.bets.get(userId);
    if (!bet) throw new Error('No active bet');
    if (bet.pending) throw new Error('Bet not confirmed'); // debit not yet collected
    if (bet.cashedOut) throw new Error('Already cashed out');
    const elapsed = Date.now() - this.startTime;
    const live = multiplierAt(elapsed);
    if (live >= this.crashPoint) throw new Error('Too late — tower already fell');
    return this._settle(userId, bet, live);
  }

  // One settlement path for manual and automatic cash-outs: the per-win cap, the
  // per-round exposure guard and the credit are applied in exactly one place,
  // and `cashedOut` makes a second settlement of the same bet impossible.
  _settle(userId, bet, live, { auto = false } = {}) {
    // Per-win multiplier ceiling (disclosed). By default equals the engine's
    // max crash multiplier, so this clamp is a no-op — `live` is already below
    // the crash point which is itself capped there. It only bites when an
    // operator publishes a lower MAX_WIN_MULT.
    const mult = round2(Math.min(live, this.maxWinMult));
    const rawPayout = Math.floor(bet.amount * mult);

    // Aggregate per-round exposure guard (disclosed). The house never settles
    // more than maxRoundExposure across all players in a single round, so one
    // whale (or a coordinated crowd) can't drain the pot on a lucky tower.
    // Applied first-come-first-served by cash-out order within the round. The
    // crash point and the winning multiplier are untouched (still provably
    // fair) — only the settled amount is bounded when the budget runs low.
    const remaining = Math.max(0, this.maxRoundExposure - this.roundExposure);
    const payout = Math.min(rawPayout, remaining);
    const capped = payout < rawPayout;
    this.roundExposure += payout;

    bet.cashedOut = true;
    bet.cashoutMultiplier = mult;
    this.wallet.credit(userId, payout);
    this.emit('cashout', {
      userId,
      username: bet.username,
      amount: bet.amount,
      multiplier: mult,
      payout,
      capped,
      auto,
      roundId: this.roundId,
    });
    return { multiplier: mult, payout, capped, balance: this.wallet.get(userId) };
  }

  snapshot() {
    let multiplier = 1.0;
    if (this.phase === 'running') multiplier = round2(Math.min(multiplierAt(Date.now() - this.startTime), this.crashPoint));
    else if (this.phase === 'crashed') multiplier = this.crashPoint;
    return {
      roundId: this.roundId,
      phase: this.phase,
      serverSeedHash: this.serverSeedHash,
      multiplier,
      history: this.history,
    };
  }
}
