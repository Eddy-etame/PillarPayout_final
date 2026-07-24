// GET /api/tournaments — public tournament listing for the lobby.
// Returns open tournaments (registration + active by default) with live
// participant counts. If a Bearer token is supplied, each row is flagged with
// `joined` so the UI can show "Rejoint" vs an entry CTA. Read-only: no money
// moves here (entry fees are charged exclusively by /api/tournaments/join,
// which routes through the adjust_balance() RPC).
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const fail = (error, status, message) =>
  NextResponse.json(message ? { error, message } : { error }, { status });

const OPEN = ['registration', 'active'];
const VALID_STATUS = new Set(['registration', 'active', 'completed', 'cancelled']);

// Optional auth — returns the user or null, never throws.
async function maybeUser(req, admin) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

export async function GET(req) {
  const admin = getSupabaseAdmin();
  if (!admin) return fail('unavailable', 503, 'Service des tournois indisponible.');

  const { searchParams } = new URL(req.url);
  const statusParam = searchParams.get('status');

  // Build the base query. Default: only open tournaments; ?status=<one> narrows it.
  let query = admin
    .from('tournaments')
    .select(
      'id,tournament_key,type,name,entry_fee,duration_ms,max_players,prize_pool_rate,' +
        'min_bets,description,start_time,end_time,status,total_entry_fees,total_prize_pool,is_weekly'
    )
    .order('start_time', { ascending: true });

  if (statusParam && VALID_STATUS.has(statusParam)) {
    query = query.eq('status', statusParam);
  } else {
    query = query.in('status', OPEN);
  }

  const { data: rows, error } = await query;
  if (error) return fail('server_error', 500, 'Impossible de charger les tournois.');

  const tournaments = rows || [];
  const ids = tournaments.map((t) => t.id);

  // Aggregate participant counts (and this user's membership) in one pass.
  const counts = new Map();
  const joinedIds = new Set();
  if (ids.length) {
    const user = await maybeUser(req, admin);
    const { data: parts } = await admin
      .from('tournament_participants')
      .select('tournament_id,user_id')
      .in('tournament_id', ids);
    for (const p of parts || []) {
      counts.set(p.tournament_id, (counts.get(p.tournament_id) || 0) + 1);
      if (user && p.user_id === user.id) joinedIds.add(p.tournament_id);
    }
  }

  return NextResponse.json({
    tournaments: tournaments.map((t) => ({
      id: t.id,
      key: t.tournament_key,
      type: t.type,
      name: t.name,
      entryFee: Number(t.entry_fee) || 0,
      durationMs: Number(t.duration_ms) || 0,
      maxPlayers: Number(t.max_players) || 0,
      prizePoolRate: Number(t.prize_pool_rate) || 0,
      minBets: Number(t.min_bets) || 0,
      description: t.description || '',
      startTime: t.start_time,
      endTime: t.end_time,
      status: t.status,
      totalEntryFees: Number(t.total_entry_fees) || 0,
      totalPrizePool: Number(t.total_prize_pool) || 0,
      isWeekly: !!t.is_weekly,
      participantCount: counts.get(t.id) || 0,
      spotsLeft:
        Number(t.max_players) > 0
          ? Math.max(0, Number(t.max_players) - (counts.get(t.id) || 0))
          : null,
      joined: joinedIds.has(t.id),
    })),
  });
}
