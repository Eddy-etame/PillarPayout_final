// /api/payments/callback — operator webhook (MTN MoMo / Orange Money).
//
// The operator (or, in mock/demo, our own tooling) POSTs the final status of a
// collection or payout here. This route is the settlement authority for the
// asynchronous path:
//   deposit    + success  → credit via adjust_balance()   (settle.creditDeposit)
//   deposit    + failed    → mark failed                    (settle.failDeposit)
//   withdrawal + success  → close the row                  (settle.completeWithdrawal)
//   withdrawal + failed    → refund via adjust_balance()    (settle.refundWithdrawal)
//
// Integrity: the credited/refunded amount is ALWAYS taken from our stored row,
// never from the webhook payload — a spoofed amount can't move more money. Every
// settle.* op is idempotent, so duplicate webhook deliveries are harmless. We
// answer 200 for anything we handled (including duplicates) so the operator
// stops retrying; only malformed / unverified calls get a 4xx.
//
// GET returns a non-secret status snapshot (provider modes) for health checks.
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getProvider, providersStatus } from '@/lib/payments';
import { creditDeposit, failDeposit, completeWithdrawal, refundWithdrawal } from '@/lib/payments/settle';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => Response.json(body, { status });

export async function GET() {
  return json({ ok: true, service: 'payments/callback', providers: providersStatus() });
}

export async function POST(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ ok: false, error: 'unavailable' }, 503);

  const url = new URL(request.url);

  // Read the raw body once (needed for signature verification), then parse JSON.
  const rawBody = await request.text();
  let body = {};
  try {
    body = rawBody ? JSON.parse(rawBody) : {};
  } catch {
    return json({ ok: false, error: 'bad_request' }, 400);
  }

  // Resolve the operator from ?provider=, body, or the transaction row itself.
  const provider = getProvider(url.searchParams.get('provider') || body?.provider || body?.gateway);

  // First gate: verify the caller. Fails CLOSED in production when no secret is
  // configured, so an unsigned/forged callback can never settle real money.
  const verifier = provider || getProvider('mtn'); // generic verifier is shared across operators
  const check = verifier.verifyCallback({ headers: request.headers, query: url.searchParams, rawBody });
  if (!check.ok) return json({ ok: false, error: 'unauthorized' }, 401);

  const parsed = (provider || verifier).parseCallback(body);

  // Locate the transaction: prefer our own reference (row id), fall back to the
  // operator reference we stored at initiation.
  let tx = null;
  if (parsed.reference != null && parsed.reference !== '') {
    const idNum = Number(parsed.reference);
    if (Number.isFinite(idNum)) {
      const { data } = await admin
        .from('payment_transactions')
        .select('id, user_id, amount, direction, status, gateway')
        .eq('id', idNum)
        .maybeSingle();
      tx = data || null;
    }
  }
  if (!tx && parsed.providerRef) {
    const { data } = await admin
      .from('payment_transactions')
      .select('id, user_id, amount, direction, status, gateway')
      .eq('gateway_transaction_id', parsed.providerRef)
      .maybeSingle();
    tx = data || null;
  }
  if (!tx) return json({ ok: false, error: 'transaction_not_found' }, 404);

  // Second gate: re-verify bound to the gateway on the STORED row, never the
  // attacker-supplied ?provider=. An attacker must not be able to pick a weaker
  // verifier for a transaction that belongs to a different operator (defence for
  // when per-operator MTN/Orange verifiers replace the shared secret).
  const boundProvider = getProvider(tx.gateway) || verifier;
  const bound = boundProvider.verifyCallback({ headers: request.headers, query: url.searchParams, rawBody });
  if (!bound.ok) return json({ ok: false, error: 'unauthorized' }, 401);

  // Replay / idempotency: a terminal transaction is already settled. Return the
  // outcome without re-running settlement, so a retried or duplicated operator
  // delivery can never double-credit or double-refund. (The settle.* claims are
  // atomic too — this is the explicit, cheap first line of that guarantee.)
  if (tx.status === 'success' || tx.status === 'failed') {
    return json({ ok: true, transactionId: tx.id, status: tx.status, already: true });
  }

  // Optional sanity check: log (never enforce credit on) a payload amount mismatch.
  if (parsed.amount != null && Number(parsed.amount) !== Number(tx.amount)) {
    console.warn(`[payments] callback amount mismatch tx ${tx.id}: payload ${parsed.amount} vs row ${tx.amount}`);
  }

  const settled = parsed.status; // 'success' | 'failed' | 'cancelled' | 'pending'

  try {
    if (tx.direction === 'deposit') {
      if (settled === 'success') {
        const r = await creditDeposit(admin, tx.id);
        return json({ ok: true, transactionId: tx.id, status: r.status, newBalance: r.balance });
      }
      if (settled === 'failed' || settled === 'cancelled') {
        await failDeposit(admin, tx.id);
        return json({ ok: true, transactionId: tx.id, status: 'failed' });
      }
      return json({ ok: true, transactionId: tx.id, status: 'pending' }); // still waiting
    }

    // withdrawal
    if (settled === 'success') {
      await completeWithdrawal(admin, tx.id);
      return json({ ok: true, transactionId: tx.id, status: 'success' });
    }
    if (settled === 'failed' || settled === 'cancelled') {
      // Record WHY before refunding, so /wallet can tell the player plainly
      // instead of showing a bare "Échoué". Written from our own vocabulary —
      // the operator's raw message is not shown to the player, but is kept for
      // ops. Non-fatal: a refund must never depend on a note being saved.
      try {
        const { data: cur } = await admin
          .from('payment_transactions')
          .select('metadata')
          .eq('id', tx.id)
          .maybeSingle();
        await admin
          .from('payment_transactions')
          .update({
            metadata: {
              ...(cur?.metadata || {}),
              failureReason: 'Le transfert a été refusé par l’opérateur. Votre solde a été recrédité.',
              operatorMessage: String(body?.message ?? body?.reason ?? '').slice(0, 200) || null,
            },
          })
          .eq('id', tx.id);
      } catch (e) {
        console.error(`[payments] could not record failure reason for tx ${tx.id}:`, e?.message || e);
      }
      const r = await refundWithdrawal(admin, tx.id);
      return json({ ok: true, transactionId: tx.id, status: 'failed', refunded: r.ok, newBalance: r.balance });
    }
    return json({ ok: true, transactionId: tx.id, status: 'pending' });
  } catch (e) {
    console.error(`[payments] callback settlement error tx ${tx.id}:`, e?.message || e);
    return json({ ok: false, error: 'settlement_error' }, 500);
  }
}
