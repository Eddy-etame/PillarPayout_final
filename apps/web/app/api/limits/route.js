// /api/limits — responsible-gaming limits & self-exclusion (LEGAL REQUIREMENT).
//
//   GET  → the caller's current limits + reality-check interval + self-exclusion
//          state (with `active` computed against now()).
//   POST → set/adjust limits, OR trigger a self-exclusion. Two shapes, one route:
//            { limits: { dailyDeposit, dailyLoss, sessionMinutes, realityCheckMinutes } }
//            { selfExclude: '24h' | '7d' | '30d' | '6m' | 'permanent' }
//
// Auth: Bearer <supabase access token> → admin.auth.getUser(token).
// Money integrity: this route NEVER touches profiles.balance. Setting a limit is a
// policy record, not a transaction. A self-exclusion, once active, cannot be
// shortened or cancelled here — the route refuses to weaken an exclusion in force.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => NextResponse.json(body, { status });

// Self-exclusion periods → duration in ms ('permanent' handled separately).
const PERIODS = {
  '24h': 24 * 60 * 60 * 1000,
  '7d': 7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
  '6m': 182 * 24 * 60 * 60 * 1000,
  permanent: null,
};

// Reasonable hard caps so a fat-fingered value can't disable the feature.
const MAX_MONEY = 100_000_000; // FCFA
const MAX_MINUTES = 24 * 60; // a day
const REALITY_CHECK_ALLOWED = [15, 30, 60, 120];

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

// Parse an optional money limit: '' / null / undefined → null (no limit); else a
// finite number in [0, MAX_MONEY]. Returns { ok, value } or { ok:false }.
function parseMoney(raw) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > MAX_MONEY) return { ok: false };
  return { ok: true, value: Math.round(n * 100) / 100 };
}

function parseMinutes(raw, max = MAX_MINUTES) {
  if (raw === null || raw === undefined || raw === '') return { ok: true, value: null };
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > max) return { ok: false };
  return { ok: true, value: n };
}

// Shape a self_exclusions row for the client, computing whether it's still active.
function shapeExclusion(row) {
  if (!row) return { active: false, permanent: false, until: null };
  const active = row.permanent || (row.until ? new Date(row.until).getTime() > Date.now() : false);
  return { active, permanent: !!row.permanent, until: row.until ?? null, created_at: row.created_at ?? null };
}

/* ----------------------------------------------------------------------- GET */
export async function GET(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service indisponible.' }, 503);

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const [limitsRes, exclRes] = await Promise.all([
    admin.from('player_limits').select('*').eq('user_id', user.id).maybeSingle(),
    admin.from('self_exclusions').select('*').eq('user_id', user.id).maybeSingle(),
  ]);
  if (limitsRes.error || exclRes.error) return json({ error: 'Erreur serveur.' }, 500);

  const l = limitsRes.data;
  return json({
    ok: true,
    limits: {
      dailyDeposit: l?.daily_deposit_limit ?? null,
      dailyLoss: l?.daily_loss_limit ?? null,
      sessionMinutes: l?.session_minutes ?? null,
      realityCheckMinutes: l?.reality_check_minutes ?? null,
    },
    selfExclusion: shapeExclusion(exclRes.data),
  });
}

/* ---------------------------------------------------------------------- POST */
export async function POST(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service indisponible.' }, 503);

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Requête invalide.' }, 400);
  }

  // A user who is already excluded cannot change their limits (they shouldn't be
  // interacting with money controls at all) — but they CAN extend an exclusion.
  const { data: existingExcl } = await admin
    .from('self_exclusions')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle();
  const current = shapeExclusion(existingExcl);

  // ---- Branch A: self-exclusion --------------------------------------------
  if (body?.selfExclude !== undefined && body?.selfExclude !== null && body?.selfExclude !== '') {
    const period = String(body.selfExclude);
    if (!(period in PERIODS)) return json({ error: 'Période invalide.' }, 400);

    const permanent = period === 'permanent';
    const until = permanent ? null : new Date(Date.now() + PERIODS[period]).toISOString();

    // Never weaken an exclusion that is still in force: reject a shorter/expiring
    // request when the current one is permanent, or ends later than the new one.
    if (current.active) {
      if (current.permanent) {
        return json({ error: 'Une auto-exclusion permanente est déjà active.' }, 409);
      }
      const currentUntil = existingExcl?.until ? new Date(existingExcl.until).getTime() : 0;
      const newUntil = permanent ? Infinity : new Date(until).getTime();
      if (newUntil <= currentUntil) {
        return json(
          { error: 'Vous ne pouvez pas raccourcir une auto-exclusion active. Choisissez une durée plus longue.' },
          409
        );
      }
    }

    const { data: saved, error: exErr } = await admin
      .from('self_exclusions')
      .upsert(
        {
          user_id: user.id,
          until,
          permanent,
          reason: typeof body.reason === 'string' ? body.reason.slice(0, 280) : null,
        },
        { onConflict: 'user_id' }
      )
      .select('*')
      .single();
    if (exErr) return json({ error: 'Erreur serveur.' }, 500);

    return json({ ok: true, selfExclusion: shapeExclusion(saved) });
  }

  // ---- Branch B: limits + reality-check ------------------------------------
  if (current.active) {
    return json({ error: 'Auto-exclusion active — les limites ne peuvent pas être modifiées.' }, 409);
  }

  const limits = body?.limits && typeof body.limits === 'object' ? body.limits : body;

  const dep = parseMoney(limits?.dailyDeposit);
  const loss = parseMoney(limits?.dailyLoss);
  const session = parseMinutes(limits?.sessionMinutes);
  const reality = parseMinutes(limits?.realityCheckMinutes, MAX_MINUTES);

  if (!dep.ok) return json({ error: 'Limite de dépôt invalide.' }, 400);
  if (!loss.ok) return json({ error: 'Limite de perte invalide.' }, 400);
  if (!session.ok) return json({ error: 'Durée de session invalide.' }, 400);
  if (!reality.ok) return json({ error: 'Intervalle de rappel invalide.' }, 400);
  if (reality.value !== null && !REALITY_CHECK_ALLOWED.includes(reality.value)) {
    return json({ error: 'Intervalle de rappel invalide.' }, 400);
  }

  const { data: saved, error: upErr } = await admin
    .from('player_limits')
    .upsert(
      {
        user_id: user.id,
        daily_deposit_limit: dep.value,
        daily_loss_limit: loss.value,
        session_minutes: session.value,
        reality_check_minutes: reality.value,
      },
      { onConflict: 'user_id' }
    )
    .select('*')
    .single();
  if (upErr) return json({ error: 'Erreur serveur.' }, 500);

  return json({
    ok: true,
    limits: {
      dailyDeposit: saved.daily_deposit_limit,
      dailyLoss: saved.daily_loss_limit,
      sessionMinutes: saved.session_minutes,
      realityCheckMinutes: saved.reality_check_minutes,
    },
  });
}
