'use client';
// Community Goals data layer (AURUM).
// Reads live data from Supabase (`community_goals` is public-readable via RLS
// `goals: read all`; participant/contribution counts are derived from
// `community_goal_contributions`, since the Supabase schema has no separate
// participants table). Falls back to illustrative demo goals when Supabase is
// not configured or nothing has been seeded yet, so the screen always renders.
//
// Integrity: money moves ONLY through the Supabase adjust_balance() RPC and
// contributions accrue server-side from real gameplay (the game server calls
// contributeToActiveGoals() as bets settle). This module therefore never writes
// balances or fabricates contributions from the client. A server-authoritative
// contribution RPC can be wired in later — see contributeToGoal() below.

import { getSupabase } from '@/lib/supabase/client';

const HOUR = 3600 * 1000;

// ---- normalization ---------------------------------------------------------
// Tolerant of both the canonical Supabase columns and the legacy naming, so a
// schema tweak on the backend never breaks the screen.
export function normalizeGoal(row = {}, extra = {}) {
  return {
    id: row.id,
    title: row.title ?? row.name ?? '',
    description: row.description ?? '',
    targetAmount: Number(row.target_amount ?? row.targetAmount ?? 0),
    currentAmount: Number(row.current_amount ?? row.currentAmount ?? 0),
    rewardType: row.reward_type ?? row.rewardType ?? 'cash_reward',
    rewardValue: Number(row.reward_value ?? row.rewardValue ?? 0),
    durationHours: Number(row.duration_hours ?? row.duration ?? 0),
    minBetAmount: Number(row.min_bet_amount ?? row.minBetAmount ?? 0),
    maxBetAmount:
      row.max_bet_amount != null
        ? Number(row.max_bet_amount)
        : row.maxBetAmount != null
        ? Number(row.maxBetAmount)
        : null,
    requiredParticipants: Number(row.required_participants ?? row.requiredParticipants ?? 1),
    startTime: row.start_time ?? row.startTime ?? null,
    endTime: row.end_time ?? row.endTime ?? null,
    status: row.status ?? 'active',
    participantCount: 0,
    contributionCount: 0,
    userContribution: 0,
    ...extra,
  };
}

// Derive participant / contribution counts (+ the current user's own total)
// from the contributions table. Best-effort: on any failure the goals are
// returned unchanged with zero counts rather than erroring the whole page.
async function attachCounts(sb, goals, userId) {
  const ids = goals.map((g) => g.id).filter((v) => v != null);
  if (!ids.length) return goals;
  try {
    const { data, error } = await sb
      .from('community_goal_contributions')
      .select('goal_id,user_id,contribution_amount')
      .in('goal_id', ids);
    if (error || !data) return goals;

    const agg = new Map();
    for (const g of goals) agg.set(g.id, { users: new Set(), count: 0, mine: 0 });
    for (const c of data) {
      const b = agg.get(c.goal_id);
      if (!b) continue;
      b.users.add(c.user_id);
      b.count += 1;
      if (userId && c.user_id === userId) b.mine += Number(c.contribution_amount || 0);
    }
    return goals.map((g) => {
      const b = agg.get(g.id);
      return b
        ? { ...g, participantCount: b.users.size, contributionCount: b.count, userContribution: b.mine }
        : g;
    });
  } catch {
    return goals;
  }
}

// ---- reads -----------------------------------------------------------------
export async function fetchCommunityGoals(userId = null) {
  const sb = getSupabase();
  if (!sb) return { active: demoActive(), completed: demoCompleted(), demo: true };

  const [activeRes, completedRes] = await Promise.all([
    sb.from('community_goals').select('*').eq('status', 'active').order('start_time', { ascending: false }),
    sb
      .from('community_goals')
      .select('*')
      .eq('status', 'completed')
      .order('end_time', { ascending: false })
      .limit(12),
  ]);

  // Table unreachable / missing → keep the screen alive with a demo preview.
  if (activeRes.error && completedRes.error) {
    return { active: demoActive(), completed: demoCompleted(), demo: true };
  }

  let active = (activeRes.data || []).map((r) => normalizeGoal(r));
  let completed = (completedRes.data || []).map((r) => normalizeGoal(r));

  // Nothing seeded yet → show an illustrative preview (clearly flagged in the UI).
  if (!active.length && !completed.length) {
    return { active: demoActive(), completed: demoCompleted(), demo: true };
  }

  active = await attachCounts(sb, active, userId);
  completed = await attachCounts(sb, completed, userId);
  return { active, completed, demo: false };
}

export async function fetchUserCommunityGoals(userId) {
  const sb = getSupabase();
  if (!sb || !userId) return [];
  try {
    const { data: contribs, error } = await sb
      .from('community_goal_contributions')
      .select('goal_id,contribution_amount')
      .eq('user_id', userId);
    if (error || !contribs?.length) return [];

    const ids = [...new Set(contribs.map((c) => c.goal_id))];
    const { data: goals, error: gErr } = await sb.from('community_goals').select('*').in('id', ids);
    if (gErr || !goals) return [];

    let mapped = goals.map((r) => normalizeGoal(r));
    mapped = await attachCounts(sb, mapped, userId);
    return mapped;
  } catch {
    return [];
  }
}

// ---- contribute ------------------------------------------------------------
// Contributions to community goals are server-authoritative and accrue from
// real gameplay. We therefore do NOT insert contribution rows from the client.
// When the backend ships a SECURITY DEFINER RPC, enable it by setting
// NEXT_PUBLIC_COMMUNITY_CONTRIBUTE_RPC=1; the expected contract is:
//   rpc('contribute_to_community_goal', { p_goal, p_bet_amount }) -> { ... }
// Until then this returns { ok:false, code:'gameplay' } and the UI guides the
// player to the table, where their winning bets feed active goals automatically.
export async function contributeToGoal({ goalId, betAmount, userId }) {
  const sb = getSupabase();
  const rpcEnabled = process.env.NEXT_PUBLIC_COMMUNITY_CONTRIBUTE_RPC === '1';
  if (!sb || !userId || !rpcEnabled) return { ok: false, code: 'gameplay' };
  try {
    const { data, error } = await sb.rpc('contribute_to_community_goal', {
      p_goal: goalId,
      p_bet_amount: betAmount,
    });
    if (error) return { ok: false, code: 'error', message: error.message };
    return { ok: true, data };
  } catch (e) {
    return { ok: false, code: 'error', message: e?.message };
  }
}

// ---- demo preview data -----------------------------------------------------
// Illustrative only. Always surfaced behind a visible "Aperçu" flag so it is
// never mistaken for live community activity.
function demoActive() {
  const now = Date.now();
  return [
    normalizeGoal(
      {
        id: 'demo-a1',
        title: 'La Tour de Yaoundé',
        description:
          "Toute la communauté grimpe ensemble. Atteignez la cagnotte partagée avant la fin du week-end et débloquez la récompense pour chaque participant.",
        target_amount: 5_000_000,
        current_amount: 3_120_000,
        reward_type: 'cash_reward',
        reward_value: 50_000,
        min_bet_amount: 500,
        max_bet_amount: 50_000,
        start_time: new Date(now - 30 * HOUR).toISOString(),
        end_time: new Date(now + 42 * HOUR).toISOString(),
        status: 'active',
      },
      { participantCount: 214, contributionCount: 1873 }
    ),
    normalizeGoal(
      {
        id: 'demo-a2',
        title: 'Fièvre du week-end',
        description:
          "Un multiplicateur bonus pour tout le monde si la communauté franchit la barre avant dimanche soir. Chaque encaissement compte.",
        target_amount: 2_000_000,
        current_amount: 1_664_000,
        reward_type: 'bonus_multiplier',
        reward_value: 2,
        min_bet_amount: 200,
        max_bet_amount: null,
        start_time: new Date(now - 12 * HOUR).toISOString(),
        end_time: new Date(now + 8 * HOUR).toISOString(),
        status: 'active',
      },
      { participantCount: 156, contributionCount: 1204 }
    ),
    normalizeGoal(
      {
        id: 'demo-a3',
        title: 'Le Défi des grimpeurs',
        description:
          "Objectif longue durée : un pari gratuit offert à chaque participant lorsque la cagnotte est remplie. On y va, pilier par pilier.",
        target_amount: 10_000_000,
        current_amount: 2_420_000,
        reward_type: 'free_bet',
        reward_value: 10_000,
        min_bet_amount: 1_000,
        max_bet_amount: 100_000,
        start_time: new Date(now - 20 * HOUR).toISOString(),
        end_time: new Date(now + 120 * HOUR).toISOString(),
        status: 'active',
      },
      { participantCount: 88, contributionCount: 402 }
    ),
  ];
}

function demoCompleted() {
  const now = Date.now();
  return [
    normalizeGoal(
      {
        id: 'demo-c1',
        title: 'Rush de la rentrée',
        description: 'Cagnotte remplie en un temps record — récompense cash distribuée à tous les participants.',
        target_amount: 3_000_000,
        current_amount: 3_000_000,
        reward_type: 'cash_reward',
        reward_value: 30_000,
        start_time: new Date(now - 200 * HOUR).toISOString(),
        end_time: new Date(now - 26 * HOUR).toISOString(),
        status: 'completed',
      },
      { participantCount: 301, contributionCount: 2551 }
    ),
    normalizeGoal(
      {
        id: 'demo-c2',
        title: 'La Nuit des piliers',
        description: 'Objectif nocturne accompli ensemble — une fonction spéciale débloquée pour la communauté.',
        target_amount: 1_500_000,
        current_amount: 1_500_000,
        reward_type: 'special_feature',
        reward_value: 1,
        start_time: new Date(now - 340 * HOUR).toISOString(),
        end_time: new Date(now - 120 * HOUR).toISOString(),
        status: 'completed',
      },
      { participantCount: 142, contributionCount: 998 }
    ),
  ];
}
