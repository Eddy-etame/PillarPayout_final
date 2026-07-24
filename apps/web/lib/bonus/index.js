// Bonus barrel — import from '@/lib/bonus'.
// math.js:   pure deterministic mirror of the SQL taper / weighting / wagering.
// engine.js: idempotent, service-role RPC wrappers over 0004_bonus.sql.
export {
  BONUS_DEFAULTS,
  wageringRequired,
  computeMatch,
  rollSignupCredit,
  applyWager,
  splitBet,
} from './math';

export {
  budgetRemaining,
  quoteDepositMatch,
  grantDepositMatch,
  grantSignupBonus,
  grantBonus,
  prepareWithdrawal,
  bonusStatus,
} from './engine';
