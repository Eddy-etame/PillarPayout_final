// GET /api/community — public listing of active community goals.
// Each goal reports its live progress (current vs target), participant and
// contribution counts, and — when a Bearer token is supplied — how much the
// caller has personally pledged. Read-only; contributions (which move money)
// go through /api/community/contribute via the adjust_balance() RPC.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const fail = (error, status, message) =>
  NextResponse.json(message ? { error, message } : { error }, { status });

async function maybeUser(req, admin) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

export async function GET(req) {
  const admin = getSupabaseAdmin();
  if (!admin) return fail('unavailable', 503, 'Service communautaire indisponible.');

  const { searchParams } = new URL(req.url);
  const includeCompleted = searchParams.get('scope') === 'all';

  let query = admin
    .from('community_goals')
    .select(
      'id,title,description,target_amount,current_amount,reward_type,reward_value,' +
        'min_bet_amount,max_bet_amount,required_participants,start_time,end_time,status'
    )
    .order('end_time', { ascending: true });

  query = includeCompleted ? query.in('status', ['active', 'completed']) : query.eq('status', 'active');

  const { data: rows, error } = await query;
  if (error) return fail('server_error', 500, 'Impossible de charger les objectifs.');

  const goals = rows || [];
  const ids = goals.map((g) => g.id);

  // Aggregate contribution stats for every listed goal in a single read.
  const participants = new Map(); // goalId -> Set(userId)
  const contribCount = new Map(); // goalId -> rows
  const userContribution = new Map(); // goalId -> amount (only if authed)
  if (ids.length) {
    const user = await maybeUser(req, admin);
    const { data: contribs } = await admin
      .from('community_goal_contributions')
      .select('goal_id,user_id,contribution_amount')
      .in('goal_id', ids);
    for (const c of contribs || []) {
      if (!participants.has(c.goal_id)) participants.set(c.goal_id, new Set());
      participants.get(c.goal_id).add(c.user_id);
      contribCount.set(c.goal_id, (contribCount.get(c.goal_id) || 0) + 1);
      if (user && c.user_id === user.id) {
        userContribution.set(
          c.goal_id,
          (userContribution.get(c.goal_id) || 0) + (Number(c.contribution_amount) || 0)
        );
      }
    }
  }

  return NextResponse.json({
    goals: goals.map((g) => {
      const target = Number(g.target_amount) || 0;
      const current = Number(g.current_amount) || 0;
      const progress = target > 0 ? Math.min(100, (current / target) * 100) : 0;
      return {
        id: g.id,
        title: g.title,
        description: g.description || '',
        targetAmount: target,
        currentAmount: current,
        progress: Math.round(progress * 100) / 100,
        rewardType: g.reward_type,
        rewardValue: Number(g.reward_value) || 0,
        minBetAmount: Number(g.min_bet_amount) || 0,
        maxBetAmount: g.max_bet_amount == null ? null : Number(g.max_bet_amount),
        requiredParticipants: Number(g.required_participants) || 1,
        startTime: g.start_time,
        endTime: g.end_time,
        status: g.status,
        participantCount: participants.get(g.id)?.size || 0,
        contributionCount: contribCount.get(g.id) || 0,
        userContribution: userContribution.get(g.id) || 0,
      };
    }),
  });
}
