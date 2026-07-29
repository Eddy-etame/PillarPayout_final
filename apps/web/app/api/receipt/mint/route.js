// ============================================================================
// POST /api/receipt/mint  { reference }  — OWNER ONLY (Bearer token).
//
// Hands a player the reference + verification key for one of THEIR completed
// withdrawals, so the client can open the public document at /recu/<ref>?h=<key>.
// The key is derived from a server secret, so it can only be minted here.
//
// Receipts are normally issued the instant a payout completes
// (lib/payments/settle.completeWithdrawal). This route also issues lazily, which
// covers two real cases: withdrawals that completed before receipts existed, and
// any completion path that failed to write the row (issuing is best-effort there
// — a payout must never fail because a document could not be printed).
//
// EXPOSURE: the reply carries a reference, two timestamps and a duration.
// No amount, ever — not even to the owner over an authenticated channel. The
// player already knows what they withdrew; putting it in this payload would only
// mean the number exists in the object the share surface renders from, and one
// careless `{...receipt}` later it is on the public document. The row this route
// reads (`payment_transactions`) does have an `amount` column, so the SELECT
// below names its columns explicitly and must keep doing so.
// ============================================================================
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { issueReceipt, receiptKey, receiptsEnabled, durationMs } from '@/lib/receipt';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

export async function POST(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service indisponible.' }, 503);
  if (!receiptsEnabled()) return json({ error: 'Les reçus ne sont pas encore activés.' }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Requête invalide.' }, 400);
  }

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const txId = Number(body?.reference ?? body?.transactionId);
  if (!Number.isInteger(txId) || txId <= 0) return json({ error: 'Référence invalide.' }, 400);

  // Already issued? Scoped to the caller — one player can never mint the key of
  // another player's receipt, even knowing the transaction id.
  const { data: existing } = await admin
    .from('withdrawal_receipts')
    .select('ref, requested_at, completed_at')
    .eq('tx_id', txId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (existing?.ref) {
    return json({
      ref: existing.ref,
      key: receiptKey(existing.ref),
      requestedAt: existing.requested_at,
      completedAt: existing.completed_at,
      durationMs: durationMs(existing.requested_at, existing.completed_at),
    });
  }

  // Explicit column list — `amount` is NOT read on this path. See the header.
  const { data: tx } = await admin
    .from('payment_transactions')
    .select('id, user_id, direction, status, created_at, updated_at')
    .eq('id', txId)
    .eq('user_id', user.id)
    .maybeSingle();

  if (!tx) return json({ error: 'Retrait introuvable.' }, 404);
  if (tx.direction !== 'withdrawal') return json({ error: 'Ce paiement n’est pas un retrait.' }, 400);
  if (tx.status !== 'success') {
    // Honest, not vague: a receipt is proof of payment, so it cannot exist
    // before the payment does. The player is told exactly why, not "erreur".
    return json({ error: 'Ce retrait n’est pas encore terminé.', code: 'not_completed' }, 409);
  }

  const issued = await issueReceipt(admin, tx);
  // Honest, not vague (same rule as the 'not_completed' case above): on a demo
  // deploy no money actually moved, so there is nothing to certify. Saying so is
  // the only acceptable answer — a signed receipt here would be a forgery, and
  // a bare 500 would read as a bug we might "fix" by issuing one.
  if (!issued.ok && issued.code === 'simulated_settlement') {
    return json(
      { error: 'Ce retrait a été simulé en mode démonstration — aucun reçu ne peut être émis.', code: 'simulated_settlement' },
      409
    );
  }
  if (!issued.ok) return json({ error: 'Impossible d’émettre le reçu.' }, 500);

  return json({
    ref: issued.ref,
    key: issued.key,
    requestedAt: issued.requestedAt,
    completedAt: issued.completedAt,
    durationMs: durationMs(issued.requestedAt, issued.completedAt),
  });
}
