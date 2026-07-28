// Supabase-backed wallet (bonus-aware).
//
// It presents the EXACT same synchronous interface as DemoWallet
// (get / debit / credit) so the provably-fair RoundEngine stays byte-for-byte
// untouched — the engine never learns whether money is in a Map or in Postgres.
//
// Money is authoritative in the database. The engine's `get()` reads the total
// spendable balance (real_balance + bonus_balance); mutations go through the
// bonus-aware SECURITY DEFINER RPCs (service role, RLS-bypassing):
//   - debit()  (a bet)    -> wallet_bet():    real-first debit + 3x wagering
//                            tracking + auto-convert of cleared bonuses.
//   - credit() (a payout) -> wallet_payout():  winnings land in real_balance.
// Both return a fresh wallet snapshot (balance + bonus state) which reconciles
// the cache and updates the max-bet-while-bonus guard.
//
// Because the engine calls debit()/credit() synchronously mid-round, we keep an
// optimistic in-memory cache: the local balance is updated instantly, the RPC
// fires in the background, and the DB's authoritative balance reconciles the
// cache (and is pushed to the client via onSync) when it resolves.
export class SupabaseWallet {
  constructor(admin, { onSync } = {}) {
    this.admin = admin;
    this.balances = new Map(); // userId -> cached total spendable (real + bonus)
    this._seq = new Map(); // userId -> monotonic counter (drops stale reconciles)
    // Per-user bonus guard state, hydrated on load and reconciled after each move.
    this.bonus = new Map(); // userId -> { active, maxBet }
    this.onSync = onSync; // optional (userId, balance) => void
  }

  // Hydrate the cache from the authoritative wallet snapshot. Call (awaited) on
  // socket connect, and again whenever a fresh read is wanted.
  async load(userId) {
    const { data, error } = await this.admin.rpc('bonus_status', { p_user: userId });
    if (error) throw new Error(`wallet load failed: ${error.message}`);
    this._applySnapshot(userId, data);
    return this.get(userId);
  }

  _applySnapshot(userId, snap) {
    if (!snap) return;
    const bal = Number(snap.balance ?? 0);
    if (Number.isFinite(bal)) this.balances.set(userId, bal);
    this.bonus.set(userId, {
      active: !!snap.has_active_bonus,
      maxBet: Number(snap.max_bet_while_bonus ?? Infinity),
    });
  }

  // --- synchronous interface consumed by RoundEngine -----------------------
  get(userId) {
    return this.balances.get(userId) ?? 0;
  }

  // AWAITED, AUTHORITATIVE debit. Unlike a payout, a bet's stake must be
  // collected in the DB *before* the engine accepts the bet — otherwise a
  // swallowed wallet_bet failure (insufficient funds, a racing web withdrawal,
  // a transient DB error) would let the house pay winnings on an uncollected
  // stake. So this resolves only after wallet_bet COMMITS, and throws on failure
  // so the engine rejects the bet.
  async debit(userId, amount) {
    const bal = this.get(userId);
    if (!(amount > 0)) throw new Error('Invalid amount');
    if (bal < amount) throw new Error('Insufficient balance');
    // Max-bet-while-bonus (authoritative backstop lives in wallet_bet; this is the
    // synchronous guard so the engine rejects the bet before it's ever placed).
    const b = this.bonus.get(userId);
    if (b?.active && amount > b.maxBet) {
      throw new Error(`Max bet while a bonus is active is ${b.maxBet}`);
    }
    await this._move(userId, 'wallet_bet', amount); // throws if the RPC fails
    return this.get(userId);
  }

  credit(userId, amount) {
    const bal = this.get(userId);
    if (!(amount >= 0)) throw new Error('Invalid amount');
    const next = bal + amount;
    // A payout credits money genuinely owed on an already-collected bet, so it
    // can stay optimistic: update the cache now and reconcile from the RPC. It
    // never creates exposure the way an unconfirmed debit would.
    this.balances.set(userId, next);
    if (amount > 0) this._move(userId, 'wallet_payout', amount).catch(() => {});
    return next;
  }

  // --- authoritative money move: await the RPC, then reconcile the snapshot ----
  // Resolves with the wallet snapshot on success; REJECTS on RPC error so an
  // awaiting caller (debit) can reject the bet.
  async _move(userId, fn, amount) {
    const seq = (this._seq.get(userId) ?? 0) + 1;
    this._seq.set(userId, seq);
    const { data, error } = await this.admin.rpc(fn, { p_user: userId, p_amount: amount });
    if (error) {
      console.error(`[wallet] ${fn}(${amount}) failed for ${userId}: ${error.message}`);
      throw new Error(error.message || `${fn} failed`);
    }
    // Only the most recently issued move reconciles the cache, so an
    // out-of-order RPC response can't clobber a newer local mutation.
    if (this._seq.get(userId) === seq) {
      this._applySnapshot(userId, data);
      const authoritative = this.get(userId);
      if (Number.isFinite(authoritative)) this.onSync?.(userId, authoritative);
    }
    return data;
  }
}
