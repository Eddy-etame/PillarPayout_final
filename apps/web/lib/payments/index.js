// Payments barrel — import from '@/lib/payments'.
// providers.js: operator adapters (MTN MoMo / Orange Money) + mock/sandbox/live.
// settle.js:    idempotent money movement through the adjust_balance() RPC.
export {
  getProvider,
  resolveProviderKey,
  providersStatus,
  cleanPhone,
  phoneValid,
  msisdn,
  normStatus,
  LIMITS,
} from './providers';

export {
  creditDeposit,
  failDeposit,
  debitWithdrawal,
  completeWithdrawal,
  refundWithdrawal,
} from './settle';
