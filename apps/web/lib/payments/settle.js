// ============================================================================
// PillarPayout — payment settlement (server, service role)
// ----------------------------------------------------------------------------
// The ONLY place a payment moves a balance. Every function is idempotent via an
// atomic status "claim" (a conditional UPDATE that only one caller can win), so
// a retried request or a duplicate operator webhook can never double-credit or
// double-refund. Money is credited/debited exclusively through the Supabase
// adjust_balance() SECURITY DEFINER RPC — never a direct balance write, and the
// amount is always taken from OUR stored row, never from the webhook payload.
//
// payment_transactions.status lifecycle:
//   deposit:    pending → (processing) → success | failed
//   withdrawal: pending → processing(debited) → success | failed(refunded)
// ============================================================================

import { grantDepositMatch } from '../bonus';
import { issueReceipt } from '../receipt';

function isInsufficient(error) {
  return String(error?.message || '').toLowerCase().includes('insufficient');
}

/**
 * Credit a confirmed deposit. Claims the row (pending → processing), calls
 * adjust_balance(+amount), then marks it success. Safe to call repeatedly.
 * @returns {Promise<{ok:boolean, already?:boolean, status:string, balance:number|null, error?:any}>}
 */
export async function creditDeposit(admin, txId) {
  const { data: claimed } = await admin
    .from('payment_transactions')
    .update({ status: 'processing' })
    .eq('id', txId)
    .eq('direction', 'deposit')
    .eq('status', 'pending')
    .select('id, user_id, amount')
    .maybeSingle();

  if (!claimed) {
    // Someone already handled (or is handling) this deposit — report current state.
    const { data: cur } = await admin.from('payment_transactions').select('status').eq('id', txId).maybeSingle();
    return { ok: cur?.status === 'success', already: true, status: cur?.status || 'unknown', balance: null };
  }

  const { data: balance, error } = await admin.rpc('adjust_balance', {
    p_user: claimed.user_id,
    p_delta: Number(claimed.amount),
    p_type: 'deposit',
    p_ref: `pay:${claimed.id}`,
  });

  if (error) {
    // Release the claim so a later retry / webhook can settle it.
    await admin.from('payment_transactions').update({ status: 'pending' }).eq('id', txId).eq('status', 'processing');
    return { ok: false, status: 'pending', balance: null, error };
  }

  await admin.from('payment_transactions').update({ status: 'success' }).eq('id', txId).eq('status', 'processing');

  // Deposit match — the honest, budget-guarded bonus for this deposit. Idempotent
  // per payment (source_ref = 'deposit:<txId>'), so duplicate webhook deliveries
  // never double-grant. Non-fatal: a failed/paused match must not fail the deposit
  // (the player's real money is already credited).
  let bonusGranted = 0;
  try {
    const b = await grantDepositMatch(admin, {
      userId: claimed.user_id,
      deposit: Number(claimed.amount),
      payTxId: claimed.id,
    });
    if (b.ok) bonusGranted = b.granted;
  } catch (e) {
    console.error(`[payments] deposit match grant failed for tx ${txId}:`, e?.message || e);
  }

  return { ok: true, status: 'success', balance: Number(balance), bonusGranted };
}

/** Mark a deposit failed (operator refused / expired). Idempotent. */
export async function failDeposit(admin, txId) {
  await admin
    .from('payment_transactions')
    .update({ status: 'failed' })
    .eq('id', txId)
    .eq('direction', 'deposit')
    .in('status', ['pending', 'processing']);
  return { ok: true, status: 'failed' };
}

/**
 * Reserve funds for a withdrawal by debiting immediately via adjust_balance(-amount).
 * Debiting up front (not "at ops review") is what prevents a user from spending
 * the same balance twice. Call right after inserting the pending row.
 * @returns {Promise<{ok:boolean, code?:string, balance:number|null}>}
 */
export async function debitWithdrawal(admin, { userId, amount, txId }) {
  const { data: balance, error } = await admin.rpc('adjust_balance', {
    p_user: userId,
    p_delta: -Math.abs(Number(amount)),
    p_type: 'withdrawal',
    p_ref: `pay:${txId}`,
  });
  if (error) {
    return { ok: false, code: isInsufficient(error) ? 'insufficient_funds' : 'server_error', balance: null };
  }
  // Funds are now reserved; move the row to processing (payout in flight).
  await admin.from('payment_transactions').update({ status: 'processing' }).eq('id', txId).eq('status', 'pending');
  return { ok: true, balance: Number(balance) };
}

/**
 * Confirm a withdrawal payout succeeded. Balance was already debited; just close
 * the row. Idempotent.
 *
 * A completed payout also ISSUES A RECEIPT (lib/receipt) — the shareable proof
 * the player owns, carrying the reference, the date and how long we took. It is
 * minted here, at the exact moment of completion, because the duration must be
 * frozen from the real timestamps and not recomputed later from a row whose
 * updated_at any subsequent write would move.
 *
 * Best-effort on purpose: a payout that SUCCEEDED must never be reported as
 * failed because a document could not be printed. If this throws (or the
 * receipts migration is not applied yet), the payout still closes and
 * /api/receipt/mint issues the receipt lazily the first time the player asks.
 */
export async function completeWithdrawal(admin, txId) {
  const { data: closed } = await admin
    .from('payment_transactions')
    .update({ status: 'success' })
    .eq('id', txId)
    .eq('direction', 'withdrawal')
    .eq('status', 'processing')
    // No `amount` in this select list — the receipt path never reads one.
    .select('id, user_id, created_at, updated_at')
    .maybeSingle();

  if (closed?.id) {
    try {
      const r = await issueReceipt(admin, closed);
      // 'receipts_disabled' (no signing secret) and 'simulated_settlement' (a
      // demo deploy — see lib/receipt.js) are both EXPECTED states, not faults.
      // Only a real failure to mint a receipt for a real payout is an error.
      if (!r.ok && r.code !== 'receipts_disabled' && r.code !== 'simulated_settlement') {
        console.error(`[payments] receipt not issued for tx ${txId}: ${r.code}`);
      }
    } catch (e) {
      console.error(`[payments] receipt issue threw for tx ${txId}:`, e?.message || e);
    }
  }

  return { ok: true, status: 'success' };
}

/**
 * Refund a withdrawal whose payout failed. Claims the row (processing → failed)
 * so exactly one caller refunds, then credits the amount back via adjust_balance.
 * If the refund RPC itself errors, the claim is reverted so it can be retried.
 * @returns {Promise<{ok:boolean, already?:boolean, balance:number|null, error?:any}>}
 */
export async function refundWithdrawal(admin, txId) {
  const { data: claimed } = await admin
    .from('payment_transactions')
    .update({ status: 'failed' })
    .eq('id', txId)
    .eq('direction', 'withdrawal')
    .eq('status', 'processing')
    .select('id, user_id, amount')
    .maybeSingle();

  if (!claimed) return { ok: true, already: true, balance: null };

  const { data: balance, error } = await admin.rpc('adjust_balance', {
    p_user: claimed.user_id,
    p_delta: Math.abs(Number(claimed.amount)),
    p_type: 'refund',
    p_ref: `pay:${claimed.id}:refund`,
  });

  if (error) {
    // Refund failed — undo the claim so a retry can reprocess; surface for ops.
    await admin.from('payment_transactions').update({ status: 'processing' }).eq('id', txId).eq('status', 'failed');
    console.error(`[payments] refund failed for tx ${txId}:`, error?.message || error);
    return { ok: false, balance: null, error };
  }

  return { ok: true, balance: Number(balance) };
}
