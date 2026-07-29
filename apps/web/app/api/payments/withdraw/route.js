// ============================================================================
// /api/payments/withdraw — THE CASH-OUT PATH.
//
//   GET   → everything the wallet screen needs to render the truth:
//           withdrawable cash, the locked bonus that a withdrawal would forfeit,
//           the ONE destination allowed, eligibility, the open request, history.
//   POST  → submit a withdrawal. Idempotent, destination-bound, amount re-read
//           server-side. { amount, idempotencyKey, acceptBonusForfeit? }
//
// ----------------------------------------------------------------------------
// THE STATE MACHINE (payment_transactions.status, direction='withdrawal')
// ----------------------------------------------------------------------------
//
//   POST ──▶ pending ───────── intent recorded. NOTHING is debited yet.
//              │
//              ├─ gate refuses ──▶ cancelled   we never took the money. Terminal.
//              │                                (KYC, no real bet, insufficient
//              │                                 withdrawable cash, lost the
//              │                                 idempotency race)
//              │
//              └─ debitWithdrawal() ──▶ processing   funds RESERVED atomically
//                       │                             via adjust_balance(-amount)
//                       │
//                       ├─ operator success ──▶ success   + receipt issued
//                       ├─ operator failed  ──▶ failed    + refund (atomic)
//                       └─ operator pending ──▶ processing (stays)
//                                 │
//                                 └─ /api/payments/callback (signed, fail-closed)
//                                        ├─ success ──▶ success + receipt
//                                        └─ failed  ──▶ failed  + refund
//
// `cancelled` and `failed` are deliberately different states, and the player is
// shown the difference: `cancelled` = we never touched your balance; `failed` =
// we reserved it, the transfer did not land, we gave it back. Collapsing them
// into one "failed" is how a player ends up believing money vanished.
//
// ----------------------------------------------------------------------------
// WHY THE ORDER OF THE CHECKS IS THE ORDER IT IS
// ----------------------------------------------------------------------------
// Every refusal that can be decided WITHOUT moving money happens before any
// money moves — and, critically, before prepare_withdrawal() runs, because that
// RPC has a side effect: it FORFEITS unwagered bonus. A validation that rejects
// the request *after* the forfeit would burn a player's bonus for a request we
// then refused. So: identity → limits → destination → snapshot → eligibility →
// explicit forfeit consent → idempotency → row → forfeit → debit → operator.
//
// NON-NEGOTIABLES honoured here:
//   • the amount is never trusted from the client beyond its face value: it is
//     re-validated against a SERVER-READ real_balance, then enforced a second
//     time inside adjust_balance() (real_balance + delta >= 0).
//   • bonus_balance is structurally unreachable: adjust_balance only moves
//     real_balance, so no bug in this file can pay out locked bonus.
//   • the destination is NEVER read from the request body. See lib/payments/
//     destination.js — same-number rule, AML.
// ============================================================================
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getProvider, LIMITS } from '@/lib/payments';
import { debitWithdrawal, completeWithdrawal, refundWithdrawal } from '@/lib/payments/settle';
import { checkKyc } from '@/lib/payments/kyc';
import { resolvePayoutDestination } from '@/lib/payments/destination';
import { prepareWithdrawal, bonusStatus } from '@/lib/bonus';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const OPEN = ['pending', 'processing'];

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

/** Merge into metadata without dropping what the previous step wrote. */
async function patchMeta(admin, txId, patch) {
  const { data } = await admin.from('payment_transactions').select('metadata').eq('id', txId).maybeSingle();
  const next = { ...(data?.metadata || {}), ...patch };
  await admin.from('payment_transactions').update({ metadata: next }).eq('id', txId);
  return next;
}

/**
 * Close a row that never reached the debit. `cancelled`, not `failed`: no money
 * was reserved, so telling the player "échoué" would be a lie about their money.
 */
async function cancelIntent(admin, txId, reason) {
  await patchMeta(admin, txId, { failureReason: reason });
  await admin
    .from('payment_transactions')
    .update({ status: 'cancelled' })
    .eq('id', txId)
    .eq('status', 'pending');
}

/* ============================================================================
 * GET — the honest wallet context.
 * ==========================================================================*/
export async function GET(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service de paiement indisponible.' }, 503);

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const snap = await bonusStatus(admin, user.id);
  const destination = await resolvePayoutDestination(admin, user);
  const kyc = await checkKyc(admin, user.id);

  // History: explicit column list. `metadata` is NOT selected wholesale — it
  // carries provider refs and operator chatter that the player has no use for
  // and that should not travel to a browser.
  const { data: rows } = await admin
    .from('payment_transactions')
    .select('id, amount, status, created_at, updated_at, payment_method, metadata')
    .eq('user_id', user.id)
    .eq('direction', 'withdrawal')
    .order('created_at', { ascending: false })
    .limit(20);

  const list = rows || [];
  const ids = list.map((r) => r.id);
  let receiptByTx = {};
  if (ids.length) {
    const { data: receipts } = await admin
      .from('withdrawal_receipts')
      .select('ref, tx_id')
      .eq('user_id', user.id)
      .in('tx_id', ids);
    for (const r of receipts || []) receiptByTx[r.tx_id] = r.ref;
  }

  const history = list.map((r) => ({
    id: r.id,
    amount: Number(r.amount),
    status: r.status,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    // Duration is only meaningful once the payout closed. For anything still in
    // flight we send null and the UI says "en cours" — never a fabricated delay.
    durationMs:
      r.status === 'success' ? Math.max(0, Date.parse(r.updated_at) - Date.parse(r.created_at)) : null,
    hasReceipt: Boolean(receiptByTx[r.id]),
    failureReason: r.status === 'failed' || r.status === 'cancelled' ? r.metadata?.failureReason || null : null,
  }));

  const open = list.find((r) => OPEN.includes(r.status)) || null;

  const withdrawable = Number(snap?.real_balance ?? 0);
  const bonusLocked = Number(snap?.bonus_balance ?? 0);
  const hasRealBet = Boolean(snap?.has_real_bet);

  // One reason, the first that actually blocks — a list of six red crosses is
  // noise; the player needs the single next thing to do.
  let reason = null;
  if (!snap?.ok) reason = 'unavailable';
  else if (kyc.code === 'account_blocked') reason = 'account_blocked';
  // 'pending' is its own reason: the player has already done their part and the
  // next move is ours. Telling them to "verify" again would be a lie.
  else if (kyc.code === 'kyc_pending') reason = 'kyc_pending';
  else if (kyc.code === 'kyc_required') reason = kyc.status === 'rejected' ? 'kyc_rejected' : 'kyc_required';
  else if (kyc.code === 'kyc_unavailable') reason = 'unavailable';
  else if (!destination.ok) reason = destination.code; // no_destination | unknown_operator
  else if (!hasRealBet) reason = 'no_real_bet';
  else if (withdrawable < LIMITS.minWithdraw) reason = 'below_min';

  return json({
    eligible: reason === null && !open,
    reason,
    withdrawable,
    bonusLocked,
    min: LIMITS.minWithdraw,
    max: LIMITS.max,
    destination: destination.ok
      ? {
          masked: destination.masked,
          label: destination.label,
          gateway: destination.gateway,
          source: destination.source, // 'funding' | 'otp'
        }
      : null,
    openRequest: open
      ? { id: open.id, amount: Number(open.amount), status: open.status, createdAt: open.created_at }
      : null,
    history,
  });
}

/* ============================================================================
 * POST — submit a withdrawal.
 * ==========================================================================*/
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

  // ── 0) IDENTITY GATE (KYC_REQUIRED=1) ─────────────────────────────────────
  // First, because AML requires a verified identity ahead of a payout and
  // because refusing here costs the player nothing — no row, no forfeit, no
  // debit. Fails CLOSED when the profile can't be read.
  const kyc = await checkKyc(admin, user.id);
  if (!kyc.ok) {
    if (kyc.code === 'account_blocked') {
      return json({ error: 'Compte suspendu. Contactez le support.', code: 'account_blocked' }, 403);
    }
    // 'kyc_required' and 'kyc_pending' are both hard refusals — they differ only
    // in what the player should do next, and `kyc.message` (from lib/kyc.js) is
    // the single French wording of that state, shared with /profile.
    if (kyc.code === 'kyc_required' || kyc.code === 'kyc_pending') {
      return json(
        {
          error: kyc.message || "Vérification d'identité requise avant tout retrait.",
          code: kyc.code,
          kycStatus: kyc.status || 'unverified',
        },
        403
      );
    }
    return json({ error: "Vérification d'identité indisponible. Réessayez." }, 503);
  }

  // ── 1) AMOUNT (face validity only; the real check is against the server balance)
  const amount = Math.round(Number(body?.amount));
  if (!Number.isFinite(amount) || amount <= 0) {
    return json({ error: 'Montant invalide.', code: 'bad_amount' }, 400);
  }
  if (amount < LIMITS.minWithdraw) {
    return json(
      { error: `Le retrait minimum est de ${LIMITS.minWithdraw} FCFA.`, code: 'below_min' },
      400
    );
  }
  if (amount > LIMITS.max) {
    return json({ error: `Le retrait maximum est de ${LIMITS.max} FCFA.`, code: 'above_max' }, 400);
  }

  // ── 2) DESTINATION — server-derived, same-number rule. The request body's
  // `phone` / `provider` (if a client still sends them) are IGNORED on purpose:
  // a player may not name a payee. See lib/payments/destination.js.
  const destination = await resolvePayoutDestination(admin, user);
  if (!destination.ok) {
    return json(
      {
        error:
          destination.code === 'unknown_operator'
            ? "Nous ne reconnaissons pas l'opérateur de votre numéro. Contactez le support."
            : 'Effectuez d’abord un dépôt depuis votre numéro Mobile Money : les retraits partent vers ce même numéro.',
        code: destination.code,
      },
      403
    );
  }

  const provider = getProvider(destination.gateway);
  if (!provider) return json({ error: 'Opérateur indisponible.' }, 503);
  // Mock mode auto-confirms payouts; never let it run against real balances in prod.
  if (provider.mockBlocked) return json({ error: 'Paiements temporairement indisponibles.' }, 503);

  // ── 3) SERVER-READ BALANCE + eligibility, BEFORE the forfeiting RPC.
  const snap = await bonusStatus(admin, user.id);
  if (!snap?.ok) return json({ error: 'Solde indisponible. Réessayez.' }, 503);

  const withdrawable = Number(snap.real_balance ?? 0);
  const bonusLocked = Number(snap.bonus_balance ?? 0);

  if (!snap.has_real_bet) {
    return json({ error: 'Placez au moins une mise réelle avant de retirer.', code: 'no_real_bet' }, 403);
  }
  if (amount > withdrawable) {
    // Names the withdrawable figure, not the headline balance — a player staring
    // at "5 000 FCFA" being told "solde insuffisant" for 3 000 concludes we are
    // stealing. The locked bonus is the missing explanation, so we give it.
    return json(
      {
        error:
          bonusLocked > 0
            ? `Solde retirable insuffisant : ${withdrawable} FCFA. ${bonusLocked} FCFA de bonus sont encore bloqués (mise 3x non atteinte).`
            : `Solde retirable insuffisant : ${withdrawable} FCFA.`,
        code: 'insufficient_withdrawable',
        withdrawable,
        bonusLocked,
      },
      402
    );
  }

  // ── 4) EXPLICIT FORFEIT CONSENT. prepare_withdrawal() destroys every still-
  // active bonus grant. That is the correct rule (unwagered bonus is not cash),
  // but it must never be a surprise: the player confirms the exact figure first.
  if (bonusLocked > 0 && body?.acceptBonusForfeit !== true) {
    return json(
      {
        error: `Ce retrait annulera ${bonusLocked} FCFA de bonus non misés.`,
        code: 'bonus_forfeit_required',
        forfeit: bonusLocked,
        withdrawable,
      },
      409
    );
  }

  // ── 5) IDEMPOTENCY + the ONE-OPEN-WITHDRAWAL invariant. ───────────────────
  // Two guarantees, no new DDL:
  //
  //   (a) Replay. The client sends a key generated once, at the confirm press.
  //       A retried request (double tap, flaky 3G re-send, back button) finds
  //       its own earlier row and gets that row's state back — never a second
  //       debit.
  //
  //   (b) Concurrency. A user may hold at most ONE open withdrawal. Enforced by
  //       insert-then-elect: after inserting, we re-read our own open rows and
  //       keep only the LOWEST id; anything else cancels itself. This is race-
  //       free without a unique index, and here is why it cannot double-debit:
  //       supabase-js returns from an insert only after that insert has
  //       committed, so each request's re-read happens strictly after its own
  //       commit. For two racers A(id=1) and B(id=2) to both proceed, each must
  //       miss the other's row. If B misses A, then B's re-read preceded A's
  //       commit, which preceded A's re-read — so A's re-read is after B's
  //       commit and A sees B. A then keeps the lowest id (its own) and B, on
  //       its own accounting, is not the lowest only if it saw A — contradiction.
  //       The row with the lowest id always survives, and it is unique.
  const idem = String(body?.idempotencyKey || '').slice(0, 64) || null;

  if (idem) {
    const { data: prior } = await admin
      .from('payment_transactions')
      .select('id, status, amount')
      .eq('user_id', user.id)
      .eq('direction', 'withdrawal')
      .filter('metadata->>idem', 'eq', idem)
      .order('id', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (prior) {
      return json({
        status: prior.status === 'success' ? 'success' : prior.status,
        reference: String(prior.id),
        transactionId: prior.id,
        amount: Number(prior.amount),
        provider: provider.key,
        already: true,
        message: 'Cette demande a déjà été enregistrée.',
      });
    }
  }

  const { data: openBefore } = await admin
    .from('payment_transactions')
    .select('id, status, amount, created_at')
    .eq('user_id', user.id)
    .eq('direction', 'withdrawal')
    .in('status', OPEN)
    .order('id', { ascending: true })
    .limit(1);
  if (openBefore?.length) {
    const o = openBefore[0];
    return json(
      {
        error: 'Un retrait est déjà en cours. Attendez qu’il se termine avant d’en demander un autre.',
        code: 'withdrawal_in_progress',
        status: o.status,
        reference: String(o.id),
        transactionId: o.id,
        amount: Number(o.amount),
      },
      409
    );
  }

  // ── 6) RECORD THE INTENT (pending — no money has moved). ──────────────────
  const { data: row, error: insErr } = await admin
    .from('payment_transactions')
    .insert({
      user_id: user.id,
      amount,
      direction: 'withdrawal',
      payment_method: provider.method,
      gateway: provider.gateway,
      phone: destination.phone, // server-derived, never the client's
      status: 'pending',
      metadata: {
        source: 'wallet_withdraw',
        mode: provider.mode,
        rail: provider.rail,
        destinationSource: destination.source,
        ...(idem ? { idem } : {}),
      },
    })
    .select('id')
    .single();
  if (insErr || !row) return json({ error: "Échec de l'enregistrement de la demande." }, 500);

  const txId = row.id;

  // Elect the survivor (see 5b).
  const { data: openNow } = await admin
    .from('payment_transactions')
    .select('id')
    .eq('user_id', user.id)
    .eq('direction', 'withdrawal')
    .in('status', OPEN)
    .order('id', { ascending: true })
    .limit(1);
  const winner = openNow?.[0]?.id;
  if (winner && winner !== txId) {
    await cancelIntent(admin, txId, 'Demande en double — une autre était déjà en cours.');
    return json(
      {
        error: 'Un retrait est déjà en cours. Attendez qu’il se termine avant d’en demander un autre.',
        code: 'withdrawal_in_progress',
        reference: String(winner),
        transactionId: winner,
      },
      409
    );
  }

  // ── 7) THE BONUS GATE (mutating). Re-asserts ≥1 real bet atomically and
  // forfeits every still-active grant, so what remains is withdrawable cash only.
  const gate = await prepareWithdrawal(admin, user.id);
  if (!gate.ok) {
    if (gate.code === 'no_real_bet') {
      await cancelIntent(admin, txId, 'Aucune mise réelle enregistrée.');
      return json({ error: 'Placez au moins une mise réelle avant de retirer.', code: 'no_real_bet' }, 403);
    }
    await cancelIntent(admin, txId, 'Vérification du retrait indisponible.');
    return json({ error: 'Échec de la vérification du retrait.' }, 500);
  }

  // Re-check against the balance the forfeit actually left behind. Between step 3
  // and here the player could have staked; this is the last read before money moves.
  if (amount > Number(gate.realBalance ?? 0)) {
    await cancelIntent(admin, txId, 'Solde retirable insuffisant au moment du traitement.');
    return json(
      {
        error: `Solde retirable insuffisant : ${Number(gate.realBalance ?? 0)} FCFA.`,
        code: 'insufficient_withdrawable',
        withdrawable: Number(gate.realBalance ?? 0),
        forfeited: Number(gate.forfeited ?? 0),
      },
      402
    );
  }

  // ── 8) RESERVE THE FUNDS (atomic; the authoritative sufficiency check). ───
  const debit = await debitWithdrawal(admin, { userId: user.id, amount, txId });
  if (!debit.ok) {
    await cancelIntent(
      admin,
      txId,
      debit.code === 'insufficient_funds' ? 'Solde insuffisant au moment du débit.' : 'Débit impossible.'
    );
    if (debit.code === 'insufficient_funds') {
      return json({ error: 'Solde insuffisant pour ce retrait.', code: 'insufficient_funds' }, 402);
    }
    return json({ error: "Échec de l'enregistrement de la demande." }, 500);
  }
  // Row is now `processing`: the money is OURS to send or give back.

  // ── 9) ASK THE RAIL TO PAY. ───────────────────────────────────────────────
  const result = await provider.requestPayout({
    amount,
    phone: destination.phone,
    reference: String(txId),
    note: `PillarPayout retrait #${txId}`,
    // Dev-only mock hint ('fail'). Ignored by sandbox/live adapters, and refused
    // outright in production so a request body can never steer a real payout.
    simulate: process.env.NODE_ENV === 'production' ? undefined : body?._simulate,
  });

  await patchMeta(admin, txId, {
    providerRef: result.providerRef || null,
    providerMessage: result.message || null,
  });
  if (result.providerRef) {
    await admin
      .from('payment_transactions')
      .update({ gateway_transaction_id: result.providerRef })
      .eq('id', txId);
  }

  const shared = {
    reference: String(txId),
    transactionId: txId,
    amount,
    provider: provider.key,
    destination: destination.masked,
    destinationLabel: destination.label,
  };

  // 9a) Refused up front → refund the reservation. The player is told why.
  if (result.status === 'failed') {
    const reason = result.message || 'Le transfert a été refusé par l’opérateur.';
    await patchMeta(admin, txId, { failureReason: reason });
    const refund = await refundWithdrawal(admin, txId);
    return json(
      {
        ...shared,
        status: 'failed',
        error: `${reason} Votre solde a été recrédité.`,
        code: 'payout_failed',
        newBalance: refund.balance,
      },
      502
    );
  }

  // 9b) Confirmed immediately (mock / instant rails) → close + mint the receipt.
  if (result.status === 'success') {
    await completeWithdrawal(admin, txId);
    return json({
      ...shared,
      status: 'success',
      newBalance: debit.balance,
      message: `Retrait de ${amount} FCFA envoyé vers ${destination.label} (${destination.masked}).`,
    });
  }

  // 9c) In flight → the signed callback settles it. Honest wording: nothing has
  // landed on the player's SIM yet.
  return json({
    ...shared,
    status: 'processing',
    newBalance: debit.balance,
    message: `Demande enregistrée. Le transfert vers ${destination.label} (${destination.masked}) est en cours.`,
  });
}
