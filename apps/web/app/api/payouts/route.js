// ============================================================================
// GET /api/payouts — PUBLIC payout proof. No auth. Cacheable. Amount-free.
// ----------------------------------------------------------------------------
// Answers the only question a Cameroonian player actually has before they
// deposit: "when I ask for my money, do I get it, and how fast?"
//
// Response (the ENTIRE contract — nothing else is ever added):
//   {
//     medianMinutes: number|null,   // median withdrawal duration, minutes
//     p90Minutes:    number|null,   // 90th percentile duration, minutes
//     completedCount: number,       // completed withdrawals in the window
//     windowDays:    30,
//     lastUpdated:   ISO-8601 string
//   }
// medianMinutes / p90Minutes are null — never 0, never a placeholder — when no
// withdrawal has completed yet. The UI says so in words.
//
// ────────────────────────────────────────────────────────────────────────────
// THE EXPOSURE RULE — the reason this file is written the way it is.
//
//     PUBLISH TIMES AND COUNTS.
//     NEVER AMOUNTS.  NEVER BALANCES.  NEVER TOTALS.  NEVER GGR.
//
// PillarPayout is PRE-LICENCE in Cameroon. A public, dated page stating how
// much player money is held would be (a) documentary evidence of unlicensed
// gaming activity, (b) a volunteered taxable base for the DGI, (c) a public
// signal of how thin the float is — which repels exactly the high-value players
// the economics need, and (d) a ratchet: once published, stopping is itself an
// alarm. Durations and counts prove the payout rail works without disclosing a
// single franc. The disclosed MAX_ROUND_EXPOSURE cap (rendered on /fairness)
// answers solvency as BOUNDED, not as TOTAL.
//
// This is enforced STRUCTURALLY, in three independent layers, so it cannot be
// broken by an inattentive future edit:
//
//   1. DATABASE  — the preferred path is the SECURITY DEFINER SQL function
//      public_payout_stats() (migration 0011). Its RETURNS TABLE signature can
//      only carry two durations and one count; `amount` is never read. Adding a
//      monetary field would require changing a function signature in a
//      migration — visible and reviewable.
//   2. QUERY     — the fallback path (used before 0011 is applied) declares its
//      columns in the frozen PUBLIC_COLUMNS list, which is validated against
//      FORBIDDEN_COLUMN at MODULE LOAD. Adding `amount` to that list does not
//      leak — it throws on import and takes the build/boot down with it.
//   3. RESPONSE  — the payload is assembled field-by-field by publicPayload().
//      A database row is NEVER spread into the response, so a column that
//      somehow arrives can still never be serialised out.
// ────────────────────────────────────────────────────────────────────────────
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
// Cacheable on purpose: this is a public trust page's data, not a live feed.
// Revalidate every 5 minutes; the CDN/browser headers below say the same thing.
export const revalidate = 300;

const WINDOW_DAYS = 30;
const MAX_ROWS = 5000; // fallback path only — hard bound on the scan

// ── LAYER 2: the only columns this route is ever allowed to read ────────────
// Timestamps, status and id. Nothing monetary, nothing free-form (metadata is
// banned too — it is a jsonb bag an amount could hide in).
const PUBLIC_COLUMNS = Object.freeze(['id', 'created_at', 'updated_at']);

// Anything from which a franc could be derived. Checked at module load, so a
// violation is a BUILD/BOOT failure, not a silent disclosure in production.
const FORBIDDEN_COLUMN =
  /amount|balance|total|sum|revenue|ggr|profit|stake|wager|payout|value|price|fee|gross|net|metadata|phone|user_id/i;

for (const col of PUBLIC_COLUMNS) {
  if (FORBIDDEN_COLUMN.test(col)) {
    // Fail closed, loudly, at import time. Do not "fix" this by relaxing the
    // regex — read the exposure rule above first.
    throw new Error(
      `[/api/payouts] EXPOSURE RULE VIOLATION: column "${col}" may never be read by a public endpoint.`
    );
  }
}
const PUBLIC_SELECT = PUBLIC_COLUMNS.join(',');

/** Round to one decimal, or null when there is genuinely nothing to report. */
function minutes(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 10) / 10;
}

/** percentile_cont, in JS — matches the SQL path exactly. `sorted` ascending. */
function percentile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// ── LAYER 3: the response is BUILT, never spread ───────────────────────────
// Every field is named here. There is no code path that copies a database row
// into the payload, so no column can ride along by accident.
function publicPayload({ median, p90, count }) {
  const n = Math.max(0, Math.trunc(Number(count) || 0));
  return {
    medianMinutes: n > 0 ? minutes(median) : null,
    p90Minutes: n > 0 ? minutes(p90) : null,
    completedCount: n,
    windowDays: WINDOW_DAYS,
    lastUpdated: new Date().toISOString(),
  };
}

const CACHE_HEADERS = {
  'Cache-Control': 'public, max-age=60, s-maxage=300, stale-while-revalidate=900',
};

export async function GET() {
  const admin = getSupabaseAdmin();
  // No database configured → we do NOT know the answer. Saying "0 retraits"
  // here would be a fabricated fact; 503 lets the UI stay silent instead.
  if (!admin) {
    return NextResponse.json({ error: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }

  // ── LAYER 1 (preferred): amount-free SQL function, migration 0011. ────────
  const rpc = await admin.rpc('public_payout_stats', { p_days: WINDOW_DAYS });
  if (!rpc.error) {
    const row = Array.isArray(rpc.data) ? rpc.data[0] : rpc.data;
    return NextResponse.json(
      publicPayload({
        median: row?.median_minutes,
        p90: row?.p90_minutes,
        count: row?.completed_count,
      }),
      { headers: CACHE_HEADERS }
    );
  }

  // ── Fallback: the function is not deployed yet (fresh/local database). ────
  // Same guarantee, enforced by PUBLIC_SELECT above.
  const since = new Date(Date.now() - WINDOW_DAYS * 86400_000).toISOString();
  const { data, error } = await admin
    .from('payment_transactions')
    .select(PUBLIC_SELECT) // ← timestamps + id ONLY. See the exposure rule.
    .eq('direction', 'withdrawal')
    .eq('status', 'success')
    .gte('created_at', since)
    .order('created_at', { ascending: false })
    .limit(MAX_ROWS);

  if (error) {
    return NextResponse.json({ error: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }

  const durations = [];
  for (const row of data || []) {
    const start = Date.parse(row.created_at);
    const end = Date.parse(row.updated_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) continue;
    durations.push((end - start) / 60000);
  }
  durations.sort((a, b) => a - b);

  return NextResponse.json(
    publicPayload({
      median: percentile(durations, 0.5),
      p90: percentile(durations, 0.9),
      count: durations.length,
    }),
    { headers: CACHE_HEADERS }
  );
}
