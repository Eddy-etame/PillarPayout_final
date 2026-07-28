// POST /api/payments/withdraw — cash out to MTN MoMo / Orange Money.
//
// Real-money integrity: the balance is DEBITED up front through the
// adjust_balance() RPC (settle.debitWithdrawal) the moment the request is
// accepted — this atomically reserves the funds and makes it impossible to
// withdraw and then re-spend the same balance. The operator payout is then
// requested:
//   • success (mock/instant) → row closed 'success', funds already gone.
//   • pending (sandbox/live) → row stays 'processing'; /api/payments/callback
//     confirms it or triggers a refund.
//   • failed up front        → the debit is refunded via adjust_balance() and
//     the row is marked 'failed'. No money is lost or invented.
//
// Body:  { provider: 'mtn'|'orange', amount: <FCFA>, phone }
// Reply: { status, reference, transactionId, amount, provider, newBalance?, message }
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getProvider, cleanPhone, phoneValid, LIMITS } from '@/lib/payments';
import { debitWithdrawal, completeWithdrawal, refundWithdrawal } from '@/lib/payments/settle';
import { prepareWithdrawal } from '@/lib/bonus';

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
  // Mock mode auto-confirms payouts; never let it run against real balances in prod.
  if (provider.mockBlocked) return json({ error: 'Paiements temporairement indisponibles.' }, 503);

  const amount = Math.round(Number(body?.amount));
  if (!Number.isFinite(amount) || amount < LIMITS.minWithdraw) {
    return json({ error: `Le retrait minimum est de ${LIMITS.minWithdraw} FCFA.` }, 400);
  }
  if (amount > LIMITS.max) {
    return json({ error: `Le retrait maximum est de ${LIMITS.max} FCFA.` }, 400);
  }

  const phone = cleanPhone(body?.phone);
  if (!phoneValid(phone)) return json({ error: 'Numéro de téléphone invalide.' }, 400);

  // 1) Record the withdrawal intent as PENDING.
  const { data: row, error: insErr } = await admin
    .from('payment_transactions')
    .insert({
      user_id: user.id,
      amount,
      direction: 'withdrawal',
      payment_method: provider.method,
      gateway: provider.gateway,
      phone,
      status: 'pending',
      metadata: { source: 'web_recharge', mode: provider.mode },
    })
    .select('id, status, amount')
    .single();
  if (insErr || !row) return json({ error: "Échec de l'enregistrement de la demande." }, 500);

  const txId = row.id;

  // 1b) Withdrawal gate (bonus integrity). Runs BEFORE the debit:
  //   • requires ≥1 settled real-money bet (blocks deposit-then-cash-out abuse),
  //   • FORFEITS any still-active (unwagered) bonus so it can't be cashed out.
  // After this, balance == real_balance, so the debit below only ever touches
  // withdrawable cash.
  const gate = await prepareWithdrawal(admin, user.id);
  if (!gate.ok) {
    await admin.from('payment_transactions').update({ status: 'failed' }).eq('id', txId).eq('status', 'pending');
    if (gate.code === 'no_real_bet') {
      return json(
        { error: 'Placez au moins une mise réelle avant de retirer.', code: 'no_real_bet' },
        403
      );
    }
    return json({ error: "Échec de la vérification du retrait." }, 500);
  }

  // 2) Reserve the funds up front (atomic; enforces sufficient balance).
  const debit = await debitWithdrawal(admin, { userId: user.id, amount, txId });
  if (!debit.ok) {
    await admin.from('payment_transactions').update({ status: 'failed' }).eq('id', txId).eq('status', 'pending');
    if (debit.code === 'insufficient_funds') {
      return json({ error: 'Solde insuffisant pour ce retrait.' }, 402);
    }
    return json({ error: "Échec de l'enregistrement de la demande." }, 500);
  }

  // 3) Request the operator payout.
  const result = await provider.requestPayout({
    amount,
    phone,
    reference: String(txId),
    note: `PillarPayout retrait #${txId}`,
    simulate: body?._simulate, // dev-only mock hint ('fail'); ignored in sandbox/live
  });

  await admin
    .from('payment_transactions')
    .update({
      gateway_transaction_id: result.providerRef || null,
      metadata: { source: 'web_recharge', mode: provider.mode, providerRef: result.providerRef || null, providerMessage: result.message || null },
    })
    .eq('id', txId);

  // 3a) Payout refused up front → refund the reserved funds.
  if (result.status === 'failed') {
    const refund = await refundWithdrawal(admin, txId);
    return json(
      {
        error: result.message || "Le transfert a échoué. Votre solde a été recrédité.",
        newBalance: refund.balance,
      },
      502
    );
  }

  // 3b) Payout confirmed immediately (mock/instant).
  if (result.status === 'success') {
    await completeWithdrawal(admin, txId);
    return json({
      status: 'success',
      reference: String(txId),
      transactionId: txId,
      amount,
      provider: provider.key,
      newBalance: debit.balance,
      message: `Retrait de ${amount} FCFA envoyé vers ${provider.label}.`,
    });
  }

  // 3c) Pending — payout in flight; confirmation/refund arrives via callback.
  return json({
    status: 'processing',
    reference: String(txId),
    transactionId: txId,
    amount,
    provider: provider.key,
    newBalance: debit.balance,
    message: 'Demande de retrait enregistrée. Traitement en cours.',
  });
}
