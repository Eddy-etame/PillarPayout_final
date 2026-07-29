// Payments barrel — import from '@/lib/payments'.
// providers.js: operator adapters (MTN MoMo / Orange Money / INTOUCH) + rail
//               switch + mock/sandbox/live.
// settle.js:    idempotent money movement through the adjust_balance() RPC.
// kyc.js:       identity gate on withdrawals (KYC_REQUIRED).
export {
  getProvider,
  resolveProviderKey,
  providersStatus,
  paymentsRail,
  isMockAllowed,
  cleanPhone,
  phoneValid,
  msisdn,
  normStatus,
  LIMITS,
} from './providers';

export { kycRequired, checkKyc } from './kyc';

// destination.js: the same-number rule — the ONE payout target a player may use.
export { resolvePayoutDestination, maskPhone, inferOperator, operatorOf } from './destination';

export {
  creditDeposit,
  failDeposit,
  debitWithdrawal,
  completeWithdrawal,
  refundWithdrawal,
} from './settle';
