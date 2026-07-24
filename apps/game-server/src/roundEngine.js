import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { generateServerSeed, hashServerSeed, getCrashPoint } from '@pillarpayout/engine';
import { config } from './config.js';

const round2 = (x) => Math.floor(x * 100) / 100;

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
  }

  start() {
    this._enterBetting();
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
    const seeds = [...this.bets.values()].map((b) => b.clientSeed).filter(Boolean).sort();
    const material = seeds.length ? seeds.join('|') : `public:${this.roundId}`;
    return crypto.createHash('sha256').update(material).digest('hex');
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
    this.history = this.history.slice(0, 50);
    this.emit('crashed', reveal);
    this._timer = setTimeout(() => this._enterBetting(), config.crashPauseMs);
  }

  placeBet(userId, amount, { username, clientSeed } = {}) {
    if (this.phase !== 'betting') throw new Error('Betting is closed');
    if (this.bets.has(userId)) throw new Error('Already placed a bet this round');
    if (!(amount >= config.minBet && amount <= config.maxBet)) {
      throw new Error(`Bet must be between ${config.minBet} and ${config.maxBet}`);
    }
    this.wallet.debit(userId, amount);
    this.bets.set(userId, {
      amount,
      username: username || userId,
      clientSeed: clientSeed || null,
      cashedOut: false,
    });
    this.emit('bet', { userId, username: username || userId, amount, roundId: this.roundId });
    return { balance: this.wallet.get(userId), roundId: this.roundId };
  }

  cashOut(userId) {
    if (this.phase !== 'running') throw new Error('Round is not running');
    const bet = this.bets.get(userId);
    if (!bet) throw new Error('No active bet');
    if (bet.cashedOut) throw new Error('Already cashed out');
    const elapsed = Date.now() - this.startTime;
    const live = multiplierAt(elapsed);
    if (live >= this.crashPoint) throw new Error('Too late — tower already fell');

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
