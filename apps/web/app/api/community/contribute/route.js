// POST /api/community/contribute — pledge money toward a community goal.
// Body: { goalId, amount }.  Auth: Bearer <supabase access token>.
// Money integrity: the pledge is debited ONLY through the adjust_balance()
// security-definer RPC (never a direct balance write). The contribution is
// recorded, the goal's running total is recomputed from the ledger, and the
// goal auto-completes once the target is reached. If the ledger insert fails
// after the debit, the pledge is refunded through the same RPC.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const fail = (error, status, message) =>
  NextResponse.json(message ? { error, message } : { error }, { status });

// "12 500 FCFA" — grouped with a plain space, fr-CM style, environment-stable.
const fcfa = (n) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FCFA`;
const round2 = (n) => Math.round(n * 100) / 100;

export async function POST(req) {
  const admin = getSupabaseAdmin();
  if (!admin) return fail('unavailable', 503, 'Service communautaire indisponible.');

  // --- Authenticate -------------------------------------------------------
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return fail('unauthorized', 401, 'Connexion requise.');
  const { data: userData, error: authErr } = await admin.auth.getUser(token);
  const user = userData?.user;
  if (authErr || !user) return fail('unauthorized', 401, 'Connexion requise.');

  // --- Parse body ---------------------------------------------------------
  let body;
  try {
    body = await req.json();
  } catch {
    return fail('bad_request', 400, 'Requête invalide.');
  }
  const goalId = body?.goalId;
  const amount = round2(Number(body?.amount));
  if (goalId === undefined || goalId === null || goalId === '') {
    return fail('bad_request', 400, 'Objectif manquant.');
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return fail('bad_request', 400, 'Montant invalide.');
  }

  // --- Load goal ----------------------------------------------------------
  const { data: goal, error: gErr } = await admin
    .from('community_goals')
    .select('id,target_amount,current_amount,min_bet_amount,max_bet_amount,status,end_time')
    .eq('id', goalId)
    .maybeSingle();
  if (gErr) return fail('server_error', 500, 'Impossible de charger l\'objectif.');
  if (!goal) return fail('not_found', 404, 'Objectif introuvable.');
  if (goal.status !== 'active') return fail('goal_closed', 409, 'Cet objectif est clôturé.');
  if (goal.end_time && new Date(goal.end_time) <= new Date()) {
    return fail('goal_expired', 409, 'Cet objectif a expiré.');
  }

  // --- Enforce per-pledge bounds -----------------------------------------
  const min = Number(goal.min_bet_amount) || 0;
  const max = goal.max_bet_amount == null ? null : Number(goal.max_bet_amount);
  if (min > 0 && amount < min) {
    return fail('below_minimum', 400, `La contribution minimum est de ${fcfa(min)}.`);
  }
  if (max != null && amount > max) {
    return fail('above_maximum', 400, `La contribution maximum est de ${fcfa(max)}.`);
  }

  // --- Debit the pledge via adjust_balance() ------------------------------
  const ref = `community_goal:${goal.id}`;
  const { data: newBalance, error: payErr } = await admin.rpc('adjust_balance', {
    p_user: user.id,
    p_delta: -amount,
    p_type: 'community_contribution',
    p_ref: ref,
  });
  if (payErr) {
    const msg = String(payErr.message || '').toLowerCase();
    if (msg.includes('insufficient')) {
      return fail('insufficient_funds', 402, 'Solde insuffisant.');
    }
    return fail('server_error', 500, 'Échec de la contribution.');
  }

  // --- Record the contribution (refund on failure) ------------------------
  const { error: insErr } = await admin.from('community_goal_contributions').insert({
    goal_id: goal.id,
    user_id: user.id,
    bet_amount: amount,
    contribution_amount: amount,
  });
  if (insErr) {
    await admin.rpc('adjust_balance', {
      p_user: user.id,
      p_delta: amount,
      p_type: 'community_contribution_refund',
      p_ref: ref,
    });
    return fail('server_error', 500, 'Échec de la contribution.');
  }

  // --- Recompute the goal total from the ledger (source of truth) ---------
  const { data: ledger } = await admin
    .from('community_goal_contributions')
    .select('contribution_amount')
    .eq('goal_id', goal.id);
  const currentAmount = round2(
    (ledger || []).reduce((s, r) => s + (Number(r.contribution_amount) || 0), 0)
  );
  const target = Number(goal.target_amount) || 0;
  const completed = target > 0 && currentAmount >= target;

  await admin
    .from('community_goals')
    .update({ current_amount: currentAmount, status: completed ? 'completed' : 'active' })
    .eq('id', goal.id);

  const progress = target > 0 ? Math.min(100, (currentAmount / target) * 100) : 0;

  return NextResponse.json({
    ok: true,
    goalId: goal.id,
    contributed: amount,
    newBalance,
    currentAmount,
    targetAmount: target,
    progress: Math.round(progress * 100) / 100,
    completed,
  });
}
