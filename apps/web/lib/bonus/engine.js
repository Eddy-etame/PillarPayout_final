// ============================================================================
// PillarPayout — bonus engine (server, service role)
// ----------------------------------------------------------------------------
// Thin, idempotent wrappers over the SECURITY DEFINER money functions in
// 0004_bonus.sql. Every real move lives in Postgres (atomic + RLS-proof); these
// just call the RPCs. Import only from server code (never the browser) — they
// require the service-role admin client.
// ============================================================================

/** Remaining daily bonus budget (FCFA). Internal — never surface to a client. */
export async function budgetRemaining(admin) {
  const { data, error } = await admin.rpc('bonus_budget_remaining');
  if (error) return { ok: false, error, remaining: 0 };
  return { ok: true, remaining: Number(data) };
}

/**
 * Honest deposit-match preview for the deposit screen. Returns the EXACT bonus
 * the given deposit would grant right now — the number shown before confirm.
 * @returns {Promise<{ok:boolean, bonus:number, error?:any}>}
 */
export async function quoteDepositMatch(admin, deposit) {
  const { data, error } = await admin.rpc('bonus_quote', { p_deposit: Number(deposit) });
  if (error) return { ok: false, bonus: 0, error };
  return { ok: true, bonus: Number(data) };
}

/**
 * Grant the deposit match on a confirmed deposit. Idempotent per payment
 * (source_ref = 'deposit:<payTxId>'), budget-guarded, never over-commits float.
 * @returns {Promise<{ok:boolean, granted:number, error?:any}>}
 */
export async function grantDepositMatch(admin, { userId, deposit, payTxId }) {
  const { data, error } = await admin.rpc('grant_deposit_match', {
    p_user: userId,
    p_deposit: Number(deposit),
    p_source_ref: `deposit:${payTxId}`,
  });
  if (error) return { ok: false, granted: 0, error };
  return { ok: true, granted: Number(data) };
}

/** Luck-weighted sign-up free credit (once per player, budget-guarded). */
export async function grantSignupBonus(admin, userId) {
  const { data, error } = await admin.rpc('grant_signup_bonus', { p_user: userId });
  if (error) return { ok: false, granted: 0, error };
  return { ok: true, granted: Number(data) };
}

/** Manual/admin bonus grant (budget-guarded). */
export async function grantBonus(admin, { userId, type = 'manual', amount, sourceRef = null }) {
  const { data, error } = await admin.rpc('grant_bonus', {
    p_user: userId,
    p_type: type,
    p_amount: Number(amount),
    p_source_ref: sourceRef,
  });
  if (error) return { ok: false, granted: 0, error };
  return { ok: true, granted: Number(data) };
}

/**
 * Withdrawal gate. Enforces "≥1 settled real bet" and FORFEITS any unwagered
 * bonus. MUST run before the withdrawal debit. Returns { ok, forfeited,
 * realBalance } or { ok:false, code:'no_real_bet' }.
 */
export async function prepareWithdrawal(admin, userId) {
  const { data, error } = await admin.rpc('prepare_withdrawal', { p_user: userId });
  if (error) {
    const code = String(error.message || '').includes('no_real_bet') ? 'no_real_bet' : 'server_error';
    return { ok: false, code, error };
  }
  return { ok: true, forfeited: Number(data?.forfeited ?? 0), realBalance: Number(data?.real_balance ?? 0) };
}

/** Full server-side wallet snapshot (balances + wagering progress). */
export async function bonusStatus(admin, userId) {
  const { data, error } = await admin.rpc('bonus_status', { p_user: userId });
  if (error) return { ok: false, error };
  return { ok: true, ...data };
}
