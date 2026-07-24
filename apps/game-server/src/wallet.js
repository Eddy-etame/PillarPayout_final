// TEMPORARY in-memory demo wallet (credits mode).
// Before real money this is replaced by a Postgres double-entry ledger with
// atomic debit/credit, idempotency keys, and an audit trail. The interface
// (get/debit/credit) is kept deliberately small so the swap is mechanical.
export class DemoWallet {
  constructor(startBalance = 5000) {
    this.startBalance = startBalance;
    this.balances = new Map();
  }

  ensure(userId) {
    if (!this.balances.has(userId)) this.balances.set(userId, this.startBalance);
    return this.balances.get(userId);
  }

  get(userId) {
    return this.ensure(userId);
  }

  debit(userId, amount) {
    const bal = this.ensure(userId);
    if (!(amount > 0)) throw new Error('Invalid amount');
    if (bal < amount) throw new Error('Insufficient balance');
    const next = bal - amount;
    this.balances.set(userId, next);
    return next;
  }

  credit(userId, amount) {
    const bal = this.ensure(userId);
    if (!(amount >= 0)) throw new Error('Invalid amount');
    const next = bal + amount;
    this.balances.set(userId, next);
    return next;
  }
}
