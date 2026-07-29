// POST /api/tournaments/join  — authoritative tournament enrolment.
// Body: { tournamentId }.  Auth: Bearer <supabase access token>.
// Money integrity: the entry fee (if any) is debited ONLY through the
// adjust_balance() security-definer RPC — never a direct balance write.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const err = (error, status) => NextResponse.json({ error }, { status });

export async function POST(req) {
  const admin = getSupabaseAdmin();
  if (!admin) return err('unavailable', 503);

  // --- Authenticate -------------------------------------------------------
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return err('unauthorized', 401);
  const { data: userData, error: authErr } = await admin.auth.getUser(token);
  const user = userData?.user;
  if (authErr || !user) return err('unauthorized', 401);

  // --- Parse body ---------------------------------------------------------
  let body;
  try {
    body = await req.json();
  } catch {
    return err('bad_request', 400);
  }
  const tournamentId = body?.tournamentId;
  if (tournamentId === undefined || tournamentId === null || tournamentId === '') {
    return err('bad_request', 400);
  }

  // --- Load tournament ----------------------------------------------------
  const { data: t, error: tErr } = await admin
    .from('tournaments')
    .select('id,tournament_key,name,entry_fee,max_players,prize_pool_rate,status')
    .eq('id', tournamentId)
    .maybeSingle();
  if (tErr) return err('server_error', 500);
  if (!t) return err('not_found', 404);
  if (t.status !== 'registration') return err('registration_closed', 409);

  // --- Guards: already joined / capacity ---------------------------------
  const { data: existing } = await admin
    .from('tournament_participants')
    .select('id')
    .eq('tournament_id', t.id)
    .eq('user_id', user.id)
    .maybeSingle();
  if (existing) return err('already_joined', 409);

  const { count } = await admin
    .from('tournament_participants')
    .select('id', { count: 'exact', head: true })
    .eq('tournament_id', t.id);
  if (Number(t.max_players) > 0 && (count || 0) >= Number(t.max_players)) {
    return err('tournament_full', 409);
  }

  // --- Resolve username ---------------------------------------------------
  const { data: profile } = await admin
    .from('profiles')
    .select('username')
    .eq('id', user.id)
    .maybeSingle();
  const username = profile?.username || user.email?.split('@')[0] || 'joueur';

  // --- Charge entry fee via adjust_balance() (only when > 0) --------------
  const entryFee = Number(t.entry_fee) || 0;
  let newBalance = null;
  if (entryFee > 0) {
    const { data: bal, error: payErr } = await admin.rpc('adjust_balance', {
      p_user: user.id,
      p_delta: -entryFee,
      p_type: 'tournament_entry',
      p_ref: t.tournament_key || String(t.id),
    });
    if (payErr) {
      const msg = String(payErr.message || '').toLowerCase();
      if (msg.includes('insufficient')) return err('insufficient_funds', 402);
      return err('server_error', 500);
    }
    newBalance = bal;
  }

  // --- Enrol --------------------------------------------------------------
  const { error: insErr } = await admin.from('tournament_participants').insert({
    tournament_id: t.id,
    user_id: user.id,
    username,
  });
  if (insErr) {
    // Unique-violation race → treat as already joined (fee, if any, already logged).
    if (insErr.code === '23505') return err('already_joined', 409);
    // Refund the entry fee if enrolment failed after debit.
    if (entryFee > 0) {
      await admin.rpc('adjust_balance', {
        p_user: user.id,
        p_delta: entryFee,
        p_type: 'tournament_entry_refund',
        p_ref: t.tournament_key || String(t.id),
      });
    }
    return err('server_error', 500);
  }

  // --- Grow the pool by the collected entry fee --------------------------
  // Best-effort accounting; the enrolment above is the source of truth.
  //
  // The pool is INCREMENTED, never recomputed as fees × rate. An admin seeds
  // total_prize_pool with the guaranteed cagnotte he puts up himself; the old
  // recompute silently erased that seed on the first paid entry, so a tournament
  // advertised at "50 000 FCFA garantis" would drop to the value of one entry
  // fee the moment someone joined. Incrementing keeps the invariant
  //   total_prize_pool = garanti + total_entry_fees × prize_pool_rate.
  if (entryFee > 0) {
    const rate = Number(t.prize_pool_rate);
    const share = Number.isFinite(rate) && rate > 0 ? rate : 1;
    const { data: cur } = await admin
      .from('tournaments')
      .select('total_entry_fees,total_prize_pool')
      .eq('id', t.id)
      .maybeSingle();
    const fees = Number(cur?.total_entry_fees || 0) + entryFee;
    const pool = Number(cur?.total_prize_pool || 0) + entryFee * share;
    await admin
      .from('tournaments')
      .update({ total_entry_fees: fees, total_prize_pool: Math.round(pool * 100) / 100 })
      .eq('id', t.id);
  }

  return NextResponse.json({ ok: true, tournamentId: t.id, newBalance });
}
