// Admin events endpoint — the only writer of `tournaments` and `community_goals`.
//   GET  → { tournaments: [...], goals: [...] } with live participant /
//          contributor counts, so the console shows what actually exists.
//   POST → { action, ... }: create_tournament, update_tournament,
//          delete_tournament, create_goal, update_goal, delete_goal.
//
// Auth model is identical to /api/admin/analytics: Bearer access token →
// profiles.role === 'admin', verified server-side with the service-role client.
// Unlike analytics there is NO demo mode: this endpoint writes real rows, so
// with no Supabase configured it refuses rather than pretending to succeed.
//
// Money integrity: nothing here moves a balance. A tournament's prize pool is
// seeded by the admin (the guaranteed part) and grows only through
// /api/tournaments/join, which debits entry fees via adjust_balance().
// A goal's current_amount is only ever recomputed from the contributions
// ledger by /api/community/contribute. This route never touches either.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/* ------------------------------------------------------------------ bounds */
const NAME_MAX = 120;
const DESC_MAX = 500;
const FEE_MAX = 5_000_000; // FCFA — a single entry fee can never exceed this
const POOL_MAX = 500_000_000; // FCFA — guaranteed pool ceiling
const PLAYERS_MAX = 100_000;
const TARGET_MAX = 500_000_000;
const REWARD_MAX = 50_000_000;
const YEAR_MS = 365 * 86_400_000;
const LIST_CAP = 200;

const TOURNAMENT_STATUS = new Set(['registration', 'active', 'completed', 'cancelled']);
const GOAL_STATUS = new Set(['active', 'completed', 'failed']);
const REWARD_TYPES = new Set(['cash_reward', 'bonus_multiplier', 'free_bet', 'special_feature']);

const bad = (message, status = 400) => NextResponse.json({ ok: false, error: message }, { status });

/* ----------------------------------------------------------------- helpers */
function bearer(request) {
  const h = request.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

// Same gate as /api/admin/analytics — Bearer token resolved server-side, then
// profiles.role checked with the service-role client (RLS cannot be spoofed).
async function requireAdmin(admin, request) {
  const token = bearer(request);
  if (!token) return { error: bad('Jeton manquant.', 401) };
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return { error: bad('Session invalide.', 401) };
  const { data: prof } = await admin.from('profiles').select('role').eq('id', data.user.id).single();
  if (prof?.role !== 'admin') return { error: bad('Accès refusé.', 403) };
  return { user: data.user };
}

async function logAdminAction(admin, adminId, action, details) {
  try {
    await admin.from('admin_logs').insert({ admin_id: adminId, action, details });
  } catch {
    /* the audit trail must never block the operation */
  }
}

const text = (v, max) => String(v ?? '').trim().slice(0, max);

// "Tournoi du samedi" → "tournoi-du-samedi". Used for tournament_key, which is
// UNIQUE — a timestamp suffix keeps two same-named tournaments from colliding.
function slugify(v) {
  return String(v || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

// Parse a datetime-local / ISO string into epoch ms, or null.
function when(v) {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

function money(v, max) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > max) return null;
  return Math.round(n * 100) / 100;
}

/* --------------------------------------------------------------------- GET */
export async function GET(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return bad('Supabase non configuré — impossible de gérer les tournois.', 503);
  const gate = await requireAdmin(admin, request);
  if (gate.error) return gate.error;

  const out = { ok: true, tournaments: [], goals: [], tournamentsReady: true, goalsReady: true };

  // ---- tournaments + live participant counts -------------------------------
  try {
    const { data, error } = await admin
      .from('tournaments')
      .select('*')
      .order('start_time', { ascending: false })
      .limit(LIST_CAP);
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    const counts = new Map();
    if (rows.length) {
      try {
        const { data: parts } = await admin
          .from('tournament_participants')
          .select('tournament_id')
          .in('tournament_id', rows.map((r) => r.id));
        for (const p of parts || []) counts.set(p.tournament_id, (counts.get(p.tournament_id) || 0) + 1);
      } catch {}
    }
    out.tournaments = rows.map((t) => ({
      id: t.id,
      key: t.tournament_key,
      name: t.name,
      description: t.description || '',
      type: t.type,
      isWeekly: t.is_weekly === true,
      entryFee: Number(t.entry_fee) || 0,
      maxPlayers: Number(t.max_players) || 0,
      prizePoolRate: Number(t.prize_pool_rate) || 0,
      minBets: Number(t.min_bets) || 0,
      startTime: t.start_time,
      endTime: t.end_time,
      status: t.status,
      totalEntryFees: Number(t.total_entry_fees) || 0,
      prizePool: Number(t.total_prize_pool) || 0,
      participants: counts.get(t.id) || 0,
      createdAt: t.created_at,
    }));
  } catch {
    out.tournamentsReady = false;
  }

  // ---- community goals + contributor counts --------------------------------
  try {
    const { data, error } = await admin
      .from('community_goals')
      .select('*')
      .order('end_time', { ascending: false })
      .limit(LIST_CAP);
    if (error) throw error;
    const rows = Array.isArray(data) ? data : [];
    const contributors = new Map();
    const contribs = new Map();
    if (rows.length) {
      try {
        const { data: cs } = await admin
          .from('community_goal_contributions')
          .select('goal_id,user_id')
          .in('goal_id', rows.map((r) => r.id));
        for (const c of cs || []) {
          if (!contributors.has(c.goal_id)) contributors.set(c.goal_id, new Set());
          contributors.get(c.goal_id).add(c.user_id);
          contribs.set(c.goal_id, (contribs.get(c.goal_id) || 0) + 1);
        }
      } catch {}
    }
    out.goals = rows.map((g) => ({
      id: g.id,
      title: g.title,
      description: g.description || '',
      targetAmount: Number(g.target_amount) || 0,
      currentAmount: Number(g.current_amount) || 0,
      rewardType: g.reward_type,
      rewardValue: Number(g.reward_value) || 0,
      minBetAmount: Number(g.min_bet_amount) || 0,
      maxBetAmount: g.max_bet_amount == null ? null : Number(g.max_bet_amount),
      requiredParticipants: Number(g.required_participants) || 1,
      startTime: g.start_time,
      endTime: g.end_time,
      status: g.status,
      contributors: contributors.get(g.id)?.size || 0,
      contributions: contribs.get(g.id) || 0,
    }));
  } catch {
    out.goalsReady = false;
  }

  return NextResponse.json(out);
}

/* -------------------------------------------------------------------- POST */
export async function POST(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return bad('Supabase non configuré — impossible de gérer les tournois.', 503);
  const gate = await requireAdmin(admin, request);
  if (gate.error) return gate.error;

  let body = {};
  try {
    body = await request.json();
  } catch {}
  const action = body?.action;
  if (!action) return bad('Action manquante.');

  /* ================================================== CREATE A TOURNAMENT */
  if (action === 'create_tournament') {
    const name = text(body.name, NAME_MAX);
    if (!name) return bad('Nom du tournoi requis.');

    const type = body.type === 'weekly' ? 'weekly' : 'regular';
    const isWeekly = type === 'weekly';

    const entryFee = money(body.entryFee, FEE_MAX);
    if (entryFee == null) {
      return bad(`Frais d'inscription invalides (0 – ${FEE_MAX.toLocaleString('fr-FR')} FCFA).`);
    }

    // The GUARANTEED pool — what Eddy puts up himself. Entry fees are added on
    // top of it by /api/tournaments/join; nothing here ever moves money.
    const prizePool = money(body.prizePool, POOL_MAX);
    if (prizePool == null) {
      return bad(`Cagnotte garantie invalide (0 – ${POOL_MAX.toLocaleString('fr-FR')} FCFA).`);
    }

    // Share of collected entry fees that flows into the pool (0–100 %).
    const rateRaw = body.prizePoolRate == null ? 100 : Number(body.prizePoolRate);
    if (!Number.isFinite(rateRaw) || rateRaw < 0 || rateRaw > 100) {
      return bad('Part des frais reversée invalide (0 – 100 %).');
    }
    const prizePoolRate = Math.round((rateRaw / 100) * 10000) / 10000;

    const maxPlayers = Number(body.maxPlayers);
    if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > PLAYERS_MAX) {
      return bad(`Nombre maximum de joueurs invalide (2 – ${PLAYERS_MAX.toLocaleString('fr-FR')}).`);
    }

    const minBetsRaw = body.minBets == null ? 0 : Number(body.minBets);
    if (!Number.isInteger(minBetsRaw) || minBetsRaw < 0 || minBetsRaw > 10_000) {
      return bad('Nombre minimum de paris invalide.');
    }

    const start = when(body.startsAt);
    const end = when(body.endsAt);
    if (start == null) return bad('Date de début invalide.');
    if (end == null) return bad('Date de fin invalide.');
    if (end <= start) return bad('La fin doit être après le début.');
    if (end - start > YEAR_MS) return bad('Durée trop longue (max 1 an).');
    if (start < Date.now() - YEAR_MS) return bad('Date de début trop ancienne.');

    const status = TOURNAMENT_STATUS.has(body.status) ? body.status : 'registration';

    const key = `${slugify(name) || 'tournoi'}-${Date.now().toString(36)}`;

    try {
      const { data, error } = await admin
        .from('tournaments')
        .insert({
          tournament_key: key,
          type,
          name,
          entry_fee: entryFee,
          duration_ms: end - start,
          max_players: maxPlayers,
          prize_pool_rate: prizePoolRate,
          min_bets: minBetsRaw,
          description: text(body.description, DESC_MAX) || null,
          start_time: new Date(start).toISOString(),
          end_time: new Date(end).toISOString(),
          status,
          total_entry_fees: 0,
          total_prize_pool: prizePool, // the guaranteed seed
          is_weekly: isWeekly,
        })
        .select('id,tournament_key')
        .single();
      if (error) throw error;
      await logAdminAction(admin, gate.user.id, 'create_tournament', {
        id: data?.id, key, name, entryFee, prizePool, status,
      });
      return NextResponse.json({
        ok: true,
        id: data?.id,
        message: `Tournoi « ${name} » créé.`,
      });
    } catch (e) {
      const missing = e?.code === 'PGRST205' || e?.code === '42P01';
      return bad(
        missing
          ? 'Table tournaments absente — appliquez la migration 0001_init.sql.'
          : 'La création du tournoi a échoué.',
        missing ? 503 : 500
      );
    }
  }

  /* ================================================== UPDATE A TOURNAMENT */
  if (action === 'update_tournament') {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return bad('Identifiant invalide.');

    const patch = {};
    if (body.status != null) {
      if (!TOURNAMENT_STATUS.has(body.status)) return bad('Statut invalide.');
      patch.status = body.status;
    }
    if (body.name != null) {
      const name = text(body.name, NAME_MAX);
      if (!name) return bad('Nom du tournoi requis.');
      patch.name = name;
    }
    if (body.description != null) patch.description = text(body.description, DESC_MAX) || null;
    if (body.prizePool != null) {
      const pool = money(body.prizePool, POOL_MAX);
      if (pool == null) return bad('Cagnotte invalide.');
      patch.total_prize_pool = pool;
    }
    if (body.startsAt != null || body.endsAt != null) {
      const start = when(body.startsAt);
      const end = when(body.endsAt);
      if (start == null || end == null) return bad('Dates invalides.');
      if (end <= start) return bad('La fin doit être après le début.');
      patch.start_time = new Date(start).toISOString();
      patch.end_time = new Date(end).toISOString();
      patch.duration_ms = end - start;
    }
    if (!Object.keys(patch).length) return bad('Rien à mettre à jour.');

    try {
      const { error } = await admin.from('tournaments').update(patch).eq('id', id);
      if (error) throw error;
      await logAdminAction(admin, gate.user.id, 'update_tournament', { id, ...patch });
      return NextResponse.json({ ok: true, message: 'Tournoi mis à jour.' });
    } catch {
      return bad('La mise à jour du tournoi a échoué.', 500);
    }
  }

  /* ================================================== DELETE A TOURNAMENT */
  // Refused once anyone has paid to enter: a paid entry is a promise, and
  // deleting the row would erase the ledger reference for the debit. Cancel it
  // instead (status = cancelled) and settle the entries.
  if (action === 'delete_tournament') {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return bad('Identifiant invalide.');
    try {
      const { count } = await admin
        .from('tournament_participants')
        .select('id', { count: 'exact', head: true })
        .eq('tournament_id', id);
      if ((count || 0) > 0) {
        return bad(
          `${count} joueur(s) déjà inscrit(s) — annulez le tournoi plutôt que de le supprimer.`,
          409
        );
      }
      const { data: row } = await admin.from('tournaments').select('name,tournament_key').eq('id', id).maybeSingle();
      const { error } = await admin.from('tournaments').delete().eq('id', id);
      if (error) throw error;
      await logAdminAction(admin, gate.user.id, 'delete_tournament', { id, ...(row || {}) });
      return NextResponse.json({ ok: true, message: 'Tournoi supprimé.' });
    } catch {
      return bad('La suppression a échoué.', 500);
    }
  }

  /* ================================================ CREATE A COMMUNITY GOAL */
  if (action === 'create_goal') {
    const title = text(body.title, NAME_MAX);
    if (!title) return bad("Titre de l'objectif requis.");

    const target = money(body.targetAmount, TARGET_MAX);
    if (target == null || target <= 0) {
      return bad(`Objectif invalide (1 – ${TARGET_MAX.toLocaleString('fr-FR')} FCFA).`);
    }

    const rewardType = REWARD_TYPES.has(body.rewardType) ? body.rewardType : 'cash_reward';
    const rewardValue = money(body.rewardValue, REWARD_MAX);
    if (rewardValue == null || rewardValue <= 0) return bad('Récompense invalide.');

    const end = when(body.endsAt);
    if (end == null) return bad('Date limite invalide.');
    const start = when(body.startsAt) ?? Date.now();
    if (end <= start) return bad('La date limite doit être après le début.');
    if (end - start > YEAR_MS) return bad('Durée trop longue (max 1 an).');

    const minBet = money(body.minBetAmount ?? 0, TARGET_MAX);
    if (minBet == null) return bad('Mise minimum invalide.');
    const maxBet = body.maxBetAmount == null || body.maxBetAmount === '' ? null : money(body.maxBetAmount, TARGET_MAX);
    if (body.maxBetAmount != null && body.maxBetAmount !== '' && maxBet == null) {
      return bad('Mise maximum invalide.');
    }
    if (maxBet != null && minBet > 0 && maxBet < minBet) return bad('La mise maximum est inférieure au minimum.');

    const required = body.requiredParticipants == null ? 1 : Number(body.requiredParticipants);
    if (!Number.isInteger(required) || required < 1 || required > PLAYERS_MAX) {
      return bad('Nombre de participants requis invalide.');
    }

    const status = GOAL_STATUS.has(body.status) ? body.status : 'active';

    try {
      const { data, error } = await admin
        .from('community_goals')
        .insert({
          title,
          description: text(body.description, DESC_MAX) || null,
          target_amount: target,
          current_amount: 0, // only /api/community/contribute ever moves this
          reward_type: rewardType,
          reward_value: rewardValue,
          duration_hours: Math.max(1, Math.round((end - start) / 3_600_000)),
          min_bet_amount: minBet,
          max_bet_amount: maxBet,
          required_participants: required,
          start_time: new Date(start).toISOString(),
          end_time: new Date(end).toISOString(),
          status,
        })
        .select('id')
        .single();
      if (error) throw error;
      await logAdminAction(admin, gate.user.id, 'create_goal', { id: data?.id, title, target, rewardType });
      return NextResponse.json({ ok: true, id: data?.id, message: `Objectif « ${title} » créé.` });
    } catch (e) {
      const missing = e?.code === 'PGRST205' || e?.code === '42P01';
      return bad(
        missing
          ? 'Table community_goals absente — appliquez la migration 0001_init.sql.'
          : "La création de l'objectif a échoué.",
        missing ? 503 : 500
      );
    }
  }

  /* ================================================ UPDATE A COMMUNITY GOAL */
  if (action === 'update_goal') {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return bad('Identifiant invalide.');

    const patch = {};
    if (body.status != null) {
      if (!GOAL_STATUS.has(body.status)) return bad('Statut invalide.');
      patch.status = body.status;
    }
    if (body.title != null) {
      const title = text(body.title, NAME_MAX);
      if (!title) return bad('Titre requis.');
      patch.title = title;
    }
    if (body.description != null) patch.description = text(body.description, DESC_MAX) || null;
    if (body.targetAmount != null) {
      const target = money(body.targetAmount, TARGET_MAX);
      if (target == null || target <= 0) return bad('Objectif invalide.');
      patch.target_amount = target;
    }
    if (body.endsAt != null) {
      const end = when(body.endsAt);
      if (end == null) return bad('Date limite invalide.');
      patch.end_time = new Date(end).toISOString();
    }
    if (!Object.keys(patch).length) return bad('Rien à mettre à jour.');

    try {
      const { error } = await admin.from('community_goals').update(patch).eq('id', id);
      if (error) throw error;
      await logAdminAction(admin, gate.user.id, 'update_goal', { id, ...patch });
      return NextResponse.json({ ok: true, message: 'Objectif mis à jour.' });
    } catch {
      return bad("La mise à jour de l'objectif a échoué.", 500);
    }
  }

  /* ================================================ DELETE A COMMUNITY GOAL */
  // Refused once real francs have been pledged — the contributions are a
  // liability, and deleting the goal would cascade the ledger away.
  if (action === 'delete_goal') {
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return bad('Identifiant invalide.');
    try {
      const { count } = await admin
        .from('community_goal_contributions')
        .select('id', { count: 'exact', head: true })
        .eq('goal_id', id);
      if ((count || 0) > 0) {
        return bad(`${count} contribution(s) enregistrée(s) — clôturez l'objectif plutôt que de le supprimer.`, 409);
      }
      const { data: row } = await admin.from('community_goals').select('title').eq('id', id).maybeSingle();
      const { error } = await admin.from('community_goals').delete().eq('id', id);
      if (error) throw error;
      await logAdminAction(admin, gate.user.id, 'delete_goal', { id, ...(row || {}) });
      return NextResponse.json({ ok: true, message: 'Objectif supprimé.' });
    } catch {
      return bad('La suppression a échoué.', 500);
    }
  }

  return bad('Action inconnue.');
}
