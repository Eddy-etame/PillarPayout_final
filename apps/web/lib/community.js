'use client';
// Community Goals data layer (AURUM).
// Reads live data from Supabase (`community_goals` is public-readable via RLS
// `goals: read all`; participant/contribution counts are derived from
// `community_goal_contributions`, since the Supabase schema has no separate
// participants table).
//
// HONESTY: this module used to fall back to three invented goals with 214 and
// 156 "participants" whenever nothing was seeded. A flagged fabrication is
// still a fabrication — it put fake community activity on a real-money product
// and it screenshotted like the real thing. There is no demo dataset any more:
// with no goals, the page says so, and the admin console is where a real one
// gets created (/admin → Tournois & Objectifs).
//
// Integrity: money moves ONLY through the server. contributeToGoal() posts to
// /api/community/contribute, which debits via the adjust_balance() RPC, writes
// the ledger row, and recomputes the goal total from that ledger. This module
// never writes a balance and never invents progress.

import { getSupabase } from '@/lib/supabase/client';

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
// Returns { active, completed, unavailable }. `unavailable` distinguishes
// "the backend is unreachable" (a fault to report) from "there are no goals
// yet" (an honest, invitable emptiness) — the page words them differently.
export async function fetchCommunityGoals(userId = null) {
  const sb = getSupabase();
  if (!sb) return { active: [], completed: [], unavailable: true };

  const [activeRes, completedRes] = await Promise.all([
    sb.from('community_goals').select('*').eq('status', 'active').order('start_time', { ascending: false }),
    sb
      .from('community_goals')
      .select('*')
      .eq('status', 'completed')
      .order('end_time', { ascending: false })
      .limit(12),
  ]);

  if (activeRes.error && completedRes.error) {
    return { active: [], completed: [], unavailable: true };
  }

  let active = (activeRes.data || []).map((r) => normalizeGoal(r));
  let completed = (completedRes.data || []).map((r) => normalizeGoal(r));

  active = await attachCounts(sb, active, userId);
  completed = await attachCounts(sb, completed, userId);
  return { active, completed, unavailable: false };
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
// Server-authoritative. POST /api/community/contribute debits the pledge with
// adjust_balance(), inserts the ledger row (refunding through the same RPC if
// the insert fails), recomputes current_amount from the ledger and auto-
// completes the goal at target. The client only carries the intent + token.
const CONTRIBUTE_ERRORS = {
  unauthorized: 'Ta session a expiré. Reconnecte-toi.',
  not_found: 'Objectif introuvable.',
  goal_closed: 'Cet objectif est clôturé.',
  goal_expired: 'Cet objectif a expiré.',
  insufficient_funds: 'Solde insuffisant.',
  below_minimum: 'Montant sous le minimum.',
  above_maximum: 'Montant au-dessus du maximum.',
  unavailable: 'Service communautaire indisponible.',
};

export async function contributeToGoal({ goalId, amount }) {
  const sb = getSupabase();
  if (!sb) return { ok: false, message: CONTRIBUTE_ERRORS.unavailable };
  try {
    const { data: { session } = {} } = await sb.auth.getSession();
    const token = session?.access_token;
    if (!token) return { ok: false, message: CONTRIBUTE_ERRORS.unauthorized };

    const res = await fetch('/api/community/contribute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ goalId, amount }),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok && json.ok) return { ok: true, data: json };
    return {
      ok: false,
      message: json.message || CONTRIBUTE_ERRORS[json.error] || "La contribution n'a pas pu être enregistrée.",
    };
  } catch {
    return { ok: false, message: 'Erreur réseau. Réessaie.' };
  }
}
