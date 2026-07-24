// ============================================================================
// PillarPayout — bonus math (pure, deterministic, unit-testable)
// ----------------------------------------------------------------------------
// A faithful mirror of the authoritative SQL in 0004_bonus.sql. The DATABASE is
// the source of truth for every real move — these functions exist so the same
// logic can be reasoned about and tested without a live Postgres, and so the
// deposit screen can preview the honest number. Keep the two in sync.
// ============================================================================

export const BONUS_DEFAULTS = Object.freeze({
  houseFloat: 100000,       // money account (FCFA)
  dailyBudgetRate: 0.05,    // 5% of float per day
  baseMatchPct: 1.0,        // headline "+100%"
  baseCap: 1000,            // start cap (FCFA)
  wagerMultiplier: 3.0,     // 3x wagering
  maxBetWhileBonus: 5000,
  signupMax: 500,
});

/** Wagering target for a granted bonus. */
export function wageringRequired(amount, mult = BONUS_DEFAULTS.wagerMultiplier) {
  return Math.round(amount * mult * 100) / 100;
}

/**
 * The HIDDEN deposit-match taper. matchPct & cap start at +100% / 1000 FCFA and
 * are a hidden function of remaining daily budget (taper down as it depletes) and
 * float (scale up as it grows). NEVER disclosed — but the RETURNED number is the
 * exact, honest bonus the deposit screen must show before confirm.
 *
 * @returns {number} whole-FCFA bonus, clamped so it never exceeds the budget.
 */
export function computeMatch({ deposit, remaining, settings = BONUS_DEFAULTS }) {
  const s = { ...BONUS_DEFAULTS, ...settings };
  if (!(deposit > 0)) return 0;
  const daily = s.houseFloat * s.dailyBudgetRate;
  if (remaining <= 0 || daily <= 0) return 0; // auto-paused

  const frac = Math.min(1, remaining / daily);      // budget health 0..1
  const floatScale = s.houseFloat / 100000;         // grows with the float
  const matchPct = s.baseMatchPct * Math.sqrt(frac) * floatScale;
  const cap = s.baseCap * floatScale * (0.25 + 0.75 * frac);
  const raw = Math.min(deposit * matchPct, cap);
  return Math.max(0, Math.floor(Math.min(raw, remaining)));
}

/**
 * Luck-weighted sign-up free credit: 80%→100, 15%→250, 5%→500, capped.
 * @param {() => number} rng - returns [0,1); defaults to Math.random.
 */
export function rollSignupCredit(rng = Math.random, signupMax = BONUS_DEFAULTS.signupMax) {
  const r = rng();
  const amt = r < 0.8 ? 100 : r < 0.95 ? 250 : 500;
  return Math.min(amt, signupMax);
}

/**
 * Apply a stake to a set of active grants (oldest first), mirroring wallet_bet's
 * wagering loop. Pure: returns NEW grant states + which ones converted. Does not
 * touch balances — the caller/DB owns money.
 *
 * @param {Array<{id:any, amount:number, wageringRequired:number, wagered:number}>} grants
 * @param {number} stake
 * @returns {{grants: Array, converted: Array}} updated grants (status added) + converted ids
 */
export function applyWager(grants, stake) {
  let remaining = stake;
  const converted = [];
  const out = grants.map((g) => ({ ...g, status: g.status || 'active' }));
  for (const g of out) {
    if (remaining <= 0) break;
    if (g.status !== 'active') continue;
    const applied = Math.min(g.wageringRequired - g.wagered, remaining);
    g.wagered += applied;
    remaining -= applied;
    if (g.wagered >= g.wageringRequired) {
      g.status = 'converted';
      converted.push(g.id);
    }
  }
  return { grants: out, converted };
}

/**
 * Real-first bet split, mirroring wallet_bet's funding order.
 * @returns {{realUse:number, bonusUse:number}}
 */
export function splitBet({ stake, realBalance, bonusBalance }) {
  const realUse = Math.min(stake, realBalance);
  const bonusUse = Math.min(stake - realUse, bonusBalance);
  return { realUse, bonusUse };
}
