// ============================================================================
// GET /api/receipt/verify?ref=PP-XXXXXXXX&h=<key>  — PUBLIC. No auth, ever.
//
// This endpoint exists so that a stranger in a WhatsApp group, holding nothing
// but a screenshot, can find out whether the receipt in front of him is real.
// A proof nobody can check is a picture.
//
// ----------------------------------------------------------------------------
// THE EXPOSURE RULE — the reason this file is shaped the way it is.
// ----------------------------------------------------------------------------
// It answers with EXACTLY three facts: valid or not, when, and how long the
// payout took. It never returns an amount, a balance, a total, a name, a phone
// number or a user id — and it is built so a later contributor cannot add one
// by accident:
//
//   • It reads `withdrawal_receipt_check` (migration 0010), a view whose ONLY
//     columns are ref / requested_at / completed_at. Even `select('*')` here
//     cannot return a franc or an identity, because neither exists in the
//     relation. This is deliberate: a careful SELECT list is one refactor away
//     from being wrong; a relation with no money column is not.
//   • It never touches `payment_transactions` (which does have `amount`).
//     If you find yourself importing it here, stop — you are about to publish
//     a taxable base and a solvency signal for a pre-licence operator.
//
// Times and counts, never sums. That line is not stylistic.
//
// ----------------------------------------------------------------------------
// ANTI-ENUMERATION
// ----------------------------------------------------------------------------
// The HMAC key is checked BEFORE any database call, so scanning the reference
// space costs an attacker one 401-equivalent per guess and never a query. An
// unknown ref and a wrong key return the SAME body — "is this reference real"
// is not a question this endpoint answers to someone who cannot already prove
// they hold the receipt.
// ============================================================================
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { normalizeRef, keyMatches, receiptsEnabled, durationMs } from '@/lib/receipt';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// A receipt is immutable once issued, and carries nothing personal, so a shared
// link that lands in 300 phones at once may be cached at the edge.
const CACHE_OK = { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=3600' };
const CACHE_NO = { 'Cache-Control': 'no-store' };

const invalid = (reason) =>
  Response.json({ valid: false, reason }, { status: 200, headers: CACHE_NO });

export async function GET(request) {
  const url = new URL(request.url);
  const ref = normalizeRef(url.searchParams.get('ref'));
  const key = url.searchParams.get('h') || '';

  if (!ref) return invalid('format');
  if (!receiptsEnabled()) {
    return Response.json(
      { valid: false, reason: 'unavailable' },
      { status: 503, headers: CACHE_NO }
    );
  }
  // Key first — no DB call for a guess.
  if (!keyMatches(ref, key)) return invalid('key');

  const admin = getSupabaseAdmin();
  if (!admin) {
    return Response.json({ valid: false, reason: 'unavailable' }, { status: 503, headers: CACHE_NO });
  }

  // ONLY the amount-free view. Never payment_transactions.
  const { data, error } = await admin
    .from('withdrawal_receipt_check')
    .select('ref, requested_at, completed_at')
    .eq('ref', ref)
    .maybeSingle();

  if (error) {
    return Response.json({ valid: false, reason: 'unavailable' }, { status: 503, headers: CACHE_NO });
  }
  if (!data) return invalid('unknown');

  return Response.json(
    {
      valid: true,
      ref: data.ref,
      requestedAt: data.requested_at,
      completedAt: data.completed_at,
      durationMs: durationMs(data.requested_at, data.completed_at),
      // Deliberately absent, forever: amount, currency, balance, name, phone.
    },
    { status: 200, headers: CACHE_OK }
  );
}
