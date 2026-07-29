// POST /api/payments/deposit — initiate a MTN MoMo / Orange Money collection.
//
// Flow (mirrors the legacy paymentService recharge, ported to Supabase):
//   1. Authenticate (Bearer access token → auth.getUser).
//   2. Insert a PENDING payment_transactions row (service role, bypasses RLS).
//   3. Ask the operator adapter to collect. In mock mode it auto-accepts so the
//      flow settles end-to-end in demo; in sandbox/live it returns 'pending' and
//      the money only lands when the operator confirms via /api/payments/callback.
//   4. On success the balance is credited ONLY through the adjust_balance() RPC
//      (settle.creditDeposit). No balance is ever written directly, and never on
//      the client — no fake credits.
//
// Body:  { provider: 'mtn'|'orange', amount: <FCFA>, phone }
// Reply: { status, reference, transactionId, amount, provider, newBalance?, message }
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getProvider, cleanPhone, phoneValid, LIMITS } from '@/lib/payments';
import { creditDeposit, failDeposit } from '@/lib/payments/settle';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => Response.json(body, { status });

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
  if (!admin) return json({ error: 'Service de paiement indisponible.' }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Requête invalide.' }, 400);
  }

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const provider = getProvider(body?.provider);
  if (!provider) return json({ error: 'Choisissez MTN MoMo ou Orange Money.' }, 400);
  // A keyless production deploy would fall back to mock mode and mint fake
  // deposits into real balances — refuse before recording any intent.
  if (provider.mockBlocked) return json({ error: 'Paiements temporairement indisponibles.' }, 503);

  const amount = Math.round(Number(body?.amount));
  if (!Number.isFinite(amount) || amount < LIMITS.minDeposit) {
    return json({ error: `Le dépôt minimum est de ${LIMITS.minDeposit} FCFA.` }, 400);
  }
  if (amount > LIMITS.max) {
    return json({ error: `Le dépôt maximum est de ${LIMITS.max} FCFA.` }, 400);
  }

  const phone = cleanPhone(body?.phone);
  if (!phoneValid(phone)) return json({ error: 'Numéro de téléphone invalide.' }, 400);

  // 1) Record the intent as PENDING.
  const { data: row, error: insErr } = await admin
    .from('payment_transactions')
    .insert({
      user_id: user.id,
      amount,
      direction: 'deposit',
      payment_method: provider.method,
      gateway: provider.gateway,
      phone,
      status: 'pending',
      metadata: { source: 'web_recharge', mode: provider.mode, rail: provider.rail },
    })
    .select('id, status, amount')
    .single();
  if (insErr || !row) return json({ error: "Échec de l'initialisation du paiement." }, 500);

  const txId = row.id;

  // 2) Ask the operator to collect.
  const result = await provider.requestDeposit({
    amount,
    phone,
    reference: String(txId),
    note: `PillarPayout dépôt #${txId}`,
    simulate: body?._simulate, // dev-only mock hint ('fail'); ignored in sandbox/live
  });

  // Persist the operator reference so the callback can correlate.
  await admin
    .from('payment_transactions')
    .update({
      gateway_transaction_id: result.providerRef || null,
      metadata: { source: 'web_recharge', mode: provider.mode, rail: provider.rail, providerRef: result.providerRef || null, providerMessage: result.message || null },
    })
    .eq('id', txId);

  // 3a) Operator refused up front.
  if (result.status === 'failed') {
    await failDeposit(admin, txId);
    return json({ error: result.message || "Le paiement a été refusé par l'opérateur." }, 402);
  }

  // 3b) Operator accepted immediately (mock/instant) → credit via adjust_balance().
  if (result.status === 'success') {
    const settled = await creditDeposit(admin, txId);
    if (!settled.ok) {
      // Balance couldn't be credited; row stays pending for retry/webhook. Honest failure.
      return json({ error: 'Le crédit du dépôt a échoué. Réessayez.' }, 500);
    }
    return json({
      status: 'success',
      reference: String(txId),
      transactionId: txId,
      amount,
      provider: provider.key,
      newBalance: settled.balance,
      bonusGranted: settled.bonusGranted || 0,
      message: settled.bonusGranted
        ? `Dépôt de ${amount} FCFA confirmé — bonus de ${settled.bonusGranted} FCFA crédité.`
        : `Dépôt de ${amount} FCFA confirmé.`,
    });
  }

  // 3c) Pending — operator will prompt the user; settlement arrives via callback.
  return json({
    status: 'pending',
    reference: String(txId),
    transactionId: txId,
    amount,
    provider: provider.key,
    message: `Confirmez le paiement de ${amount} FCFA sur votre téléphone (${provider.label}).`,
  });
}
