// ============================================================================
// /api/admin/payouts — LA CAISSE. Withdrawal operations + identity decisions.
// ----------------------------------------------------------------------------
// This is the endpoint the business is actually run from on day one: the queue
// of money waiting to leave, the guardrails that say whether it safely can, and
// the two decisions an operator makes all day — pay this, or refuse this.
//
//   GET  → { queue, kycQueue, guard, settings }
//   POST → { action: approve_payout | reject_payout | retry_payout
//                  | kyc_verify | kyc_reject }
//
// ─────────────────────────────────────────────────────────────────────────────
// AMOUNTS ARE ALLOWED HERE — AND ONLY HERE.
//
// THE EXPOSURE RULE bans amounts, balances, totals and GGR from PUBLIC
// surfaces. This route is behind the admin gate (Bearer token → profiles.role
// === 'admin', verified server-side with the service-role client, exactly like
// /api/admin/analytics). An operator who cannot see the size of the queue
// cannot run a float. So amounts are published here, and NOWHERE else: nothing
// in this file may ever be re-exported, cached publicly, or read by an
// unauthenticated route. `Cache-Control: no-store` is set on every response.
// ─────────────────────────────────────────────────────────────────────────────
//
// MONEY SAFETY — the rules this file obeys, in order:
//
//   1. NO NEW MONEY PATH. Every franc moves through lib/payments/settle.js
//      (completeWithdrawal / refundWithdrawal), which claims the row's status
//      atomically and calls the adjust_balance() RPC. This route contains no
//      arithmetic on a balance and never writes profiles.balance.
//   2. AMOUNTS COME FROM OUR ROW. The client sends an id and a reason. It never
//      sends an amount, a user id, or a status to write.
//   3. A REFUSAL REFUNDS. The balance was debited when the player asked
//      (settle.debitWithdrawal). Rejecting a payout therefore CREDITS the money
//      back — it is not a silent status flip. refundWithdrawal() is idempotent.
//   4. NOTHING IS RE-DEBITED. A 'failed' withdrawal has already been refunded;
//      "retry" on it is refused in words rather than quietly taking the money
//      out of the player's balance a second time.
//   5. EVERY DECISION IS LOGGED to admin_logs with the actor and the timestamp,
//      before the operator sees a success toast. Never with identity documents.
// ============================================================================
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { getProvider } from '@/lib/payments';
import { completeWithdrawal, refundWithdrawal } from '@/lib/payments/settle';
import { kycStatusOf, kycRequired, isMissingKycColumn, isMissingKycTable, maskIdNumber } from '@/lib/kyc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const bad = (error, status = 400) => json({ ok: false, error }, status);

const DAY = 86_400_000;
const QUEUE_CAP = 200;
const HISTORY_CAP = 50;
const KYC_CAP = 50;
const NOTE_MAX = 300;

/* --------------------------------------------------------------- settings */
function envNum(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * The three dials an operator turns. Env-driven so going live is a config
 * change, not a deploy: fill in operator credentials, flip PAYMENTS_MODE, set
 * these to the real float's numbers.
 */
function opsSettings() {
  return {
    // A single payout at or above this is FLAGGED for a second look. 100 000
    // FCFA ≈ the point where a Cameroonian mobile-money payout stops looking
    // like a win and starts looking like a laundering leg.
    largeThreshold: envNum('PAYOUT_LARGE_THRESHOLD', 100_000),
    // Share of the float that may leave in one day before the console shouts.
    dailyCapRate: Math.min(1, envNum('PAYOUT_DAILY_CAP_RATE', 0.25)),
  };
}

/* ------------------------------------------------------------------- gate */
function bearer(request) {
  const h = request.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1] : null;
}

// Identical gate to /api/admin/analytics and /api/admin/events.
async function requireAdmin(admin, request) {
  const token = bearer(request);
  if (!token) return { error: bad('Jeton manquant.', 401) };
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data?.user) return { error: bad('Session invalide.', 401) };
  const { data: prof } = await admin.from('profiles').select('role').eq('id', data.user.id).single();
  if (prof?.role !== 'admin') return { error: bad('Accès refusé.', 403) };
  return { user: data.user };
}

// Best-effort audit trail. NEVER carries an identity document — see 0012 rule 4.
async function logAdminAction(admin, adminId, action, details) {
  try {
    await admin.from('admin_logs').insert({ admin_id: adminId, action, details });
  } catch {
    /* the audit write must never block the money decision */
  }
}

const text = (v, max = NOTE_MAX) => String(v ?? '').trim().slice(0, max);

/* ------------------------------------------------------------------ shape */
const METHOD_LABEL = {
  mtn_mobile_money: 'MTN MoMo',
  orange_money: 'Orange Money',
  bank_transfer: 'Virement',
};

/**
 * Merge an ops trail into payment_transactions.metadata.
 *
 * The ops trail lives in the existing `metadata` jsonb rather than in new
 * columns on purpose: payment_transactions is the money table, and adding
 * operator chatter as first-class columns invites a future SELECT to carry it
 * somewhere it should not go. `metadata` is already banned by name from the
 * public /api/payouts route's frozen column list, so the trail inherits that
 * protection. admin_logs remains the authoritative, append-only audit.
 */
async function stampOps(admin, txId, entry) {
  try {
    const { data } = await admin
      .from('payment_transactions')
      .select('metadata')
      .eq('id', txId)
      .maybeSingle();
    const meta = (data && typeof data.metadata === 'object' && data.metadata) || {};
    const trail = Array.isArray(meta.opsTrail) ? meta.opsTrail.slice(-9) : [];
    trail.push(entry);
    await admin
      .from('payment_transactions')
      .update({ metadata: { ...meta, ops: entry, opsTrail: trail } })
      .eq('id', txId);
  } catch {
    /* the trail is a convenience; admin_logs is the record */
  }
}

function shapeRow(r, profile, settings, now) {
  const amount = Number(r.amount) || 0;
  const created = r.created_at ? Date.parse(r.created_at) : null;
  const meta = (typeof r.metadata === 'object' && r.metadata) || {};
  return {
    id: r.id,
    amount,
    status: r.status,
    method: METHOD_LABEL[r.payment_method] || r.payment_method || '—',
    gateway: r.gateway || null,
    // The payout destination. An operator paying by hand needs the number; it
    // never leaves the admin gate.
    phone: r.phone || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    ageMinutes: created ? Math.max(0, Math.round((now - created) / 60_000)) : null,
    providerRef: meta.providerRef || r.gateway_transaction_id || null,
    providerMessage: meta.providerMessage || null,
    failureReason: meta.failureReason || null,
    mode: meta.mode || null,
    ops: meta.ops || null,
    // A single payout above the threshold: the flag that stops an operator from
    // approving a laundering-shaped amount on autopilot.
    large: amount >= settings.largeThreshold,
    player: {
      id: r.user_id,
      username: profile?.username || 'Joueur',
      kycStatus: kycStatusOf(profile),
      blocked: profile?.is_blocked === true,
    },
  };
}

/* --------------------------------------------------------------------- GET */
export async function GET(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return bad('Supabase non configuré — la caisse ne peut pas être ouverte.', 503);
  const gate = await requireAdmin(admin, request);
  if (gate.error) return gate.error;

  const now = Date.now();
  const settings = opsSettings();
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  /* ---- 1) the live queue: money that has left a balance but not the house -- */
  let openRows = [];
  try {
    const { data, error } = await admin
      .from('payment_transactions')
      .select('id,user_id,amount,status,payment_method,gateway,gateway_transaction_id,phone,metadata,created_at,updated_at')
      .eq('direction', 'withdrawal')
      .in('status', ['pending', 'processing'])
      .order('created_at', { ascending: true })
      .limit(QUEUE_CAP);
    if (error) throw error;
    openRows = data || [];
  } catch {
    return bad('Lecture de la file de paiement impossible.', 500);
  }

  /* ---- 2) recent failures (retry / explain) and recent payments (context) -- */
  let failedRows = [];
  let paidRows = [];
  try {
    const { data } = await admin
      .from('payment_transactions')
      .select('id,user_id,amount,status,payment_method,gateway,gateway_transaction_id,phone,metadata,created_at,updated_at')
      .eq('direction', 'withdrawal')
      .in('status', ['failed', 'cancelled'])
      .gte('created_at', new Date(now - 7 * DAY).toISOString())
      .order('created_at', { ascending: false })
      .limit(HISTORY_CAP);
    failedRows = data || [];
  } catch {}
  try {
    const { data } = await admin
      .from('payment_transactions')
      .select('id,user_id,amount,status,payment_method,gateway,gateway_transaction_id,phone,metadata,created_at,updated_at')
      .eq('direction', 'withdrawal')
      .eq('status', 'success')
      .gte('updated_at', new Date(now - DAY).toISOString())
      .order('updated_at', { ascending: false })
      .limit(HISTORY_CAP);
    paidRows = data || [];
  } catch {}

  /* ---- 3) the players behind those rows, with their identity state -------- */
  const ids = [...new Set([...openRows, ...failedRows, ...paidRows].map((r) => r.user_id).filter(Boolean))];
  let profById = new Map();
  if (ids.length) {
    // Tolerate a database where 0012 has not been applied: retry without
    // kyc_status rather than losing the whole queue over a missing column.
    let profs = null;
    try {
      const res = await admin.from('profiles').select('id,username,is_verified,is_blocked,kyc_status').in('id', ids);
      if (res.error && isMissingKycColumn(res.error)) throw res.error;
      profs = res.data;
    } catch {
      try {
        const res = await admin.from('profiles').select('id,username,is_verified,is_blocked').in('id', ids);
        profs = res.data;
      } catch {}
    }
    for (const p of profs || []) profById.set(p.id, p);
  }

  const pending = openRows.map((r) => shapeRow(r, profById.get(r.user_id), settings, now));
  const failed = failedRows.map((r) => shapeRow(r, profById.get(r.user_id), settings, now));
  const paid = paidRows.map((r) => shapeRow(r, profById.get(r.user_id), settings, now));

  /* ---- 4) the float guard ------------------------------------------------- */
  let houseFloat = null;
  try {
    const { data } = await admin.from('bonus_settings').select('house_float').limit(1);
    if (Array.isArray(data) && data.length) houseFloat = Number(data[0].house_float) || 0;
  } catch {}

  let paidToday = 0;
  let paidTodayCount = 0;
  try {
    const { data } = await admin
      .from('payment_transactions')
      .select('amount')
      .eq('direction', 'withdrawal')
      .eq('status', 'success')
      .gte('updated_at', startOfDay.toISOString())
      .limit(QUEUE_CAP * 5);
    for (const r of data || []) {
      paidToday += Number(r.amount) || 0;
      paidTodayCount += 1;
    }
  } catch {}

  const pendingTotal = pending.reduce((a, r) => a + r.amount, 0);
  const dailyCap = houseFloat != null ? Math.round(houseFloat * settings.dailyCapRate) : null;
  const floatAfterToday = houseFloat != null ? houseFloat - paidToday : null;

  const guard = {
    houseFloat,
    dailyCapRate: settings.dailyCapRate,
    dailyCap,
    paidToday: Math.round(paidToday),
    paidTodayCount,
    dailyRemaining: dailyCap != null ? Math.max(0, dailyCap - Math.round(paidToday)) : null,
    dailyUsedPct: dailyCap ? Math.round((paidToday / dailyCap) * 100) : null,
    pendingCount: pending.length,
    pendingTotal: Math.round(pendingTotal),
    failedCount: failed.length,
    largeThreshold: settings.largeThreshold,
    largeCount: pending.filter((r) => r.large).length,
    // The three sentences an operator must never have to compute themselves.
    dailyCapBreached: dailyCap != null && paidToday >= dailyCap,
    dailyCapWarn: dailyCap != null && paidToday >= dailyCap * 0.8 && paidToday < dailyCap,
    // The one that matters: can what is owed actually be paid from what is left?
    floatShort: floatAfterToday != null && pendingTotal > floatAfterToday,
    floatShortfall:
      floatAfterToday != null && pendingTotal > floatAfterToday
        ? Math.round(pendingTotal - floatAfterToday)
        : 0,
    floatUnknown: houseFloat == null,
  };

  /* ---- 5) identity files waiting for a decision --------------------------- */
  let kycQueue = [];
  let kycReady = true;
  try {
    const { data, error } = await admin
      .from('kyc_submissions')
      .select('id,user_id,full_name,date_of_birth,id_type,id_number,id_country,city,phone,status,created_at,provider')
      .eq('status', 'pending')
      .order('created_at', { ascending: true })
      .limit(KYC_CAP);
    if (error) throw error;
    const kycIds = [...new Set((data || []).map((r) => r.user_id))].filter((id) => !profById.has(id));
    if (kycIds.length) {
      try {
        const { data: extra } = await admin.from('profiles').select('id,username,is_verified,is_blocked').in('id', kycIds);
        for (const p of extra || []) profById.set(p.id, p);
      } catch {}
    }
    kycQueue = (data || []).map((r) => ({
      id: r.id,
      userId: r.user_id,
      username: profById.get(r.user_id)?.username || 'Joueur',
      // An operator comparing a card in their hand needs the name, the birth
      // date and the last digits. They do NOT need — and this console never
      // renders — a full document number.
      fullName: r.full_name || null,
      dateOfBirth: r.date_of_birth || null,
      idType: r.id_type || null,
      idNumberMasked: maskIdNumber(r.id_number),
      idCountry: r.id_country || 'CM',
      city: r.city || null,
      phone: r.phone || null,
      provider: r.provider || 'manual',
      createdAt: r.created_at,
    }));
  } catch (e) {
    if (isMissingKycTable(e)) kycReady = false;
  }

  return json({
    ok: true,
    generatedAt: new Date(now).toISOString(),
    kycReady,
    // Is the gate armed right now? The console must never let an operator
    // believe withdrawals are being checked when KYC_REQUIRED is still 0.
    kycEnforced: kycRequired(),
    settings,
    guard,
    queue: { pending, failed, paid },
    kycQueue,
  });
}

/* -------------------------------------------------------------------- POST */
export async function POST(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return bad('Supabase non configuré — aucune action possible.', 503);
  const gate = await requireAdmin(admin, request);
  if (gate.error) return gate.error;

  let body = {};
  try {
    body = await request.json();
  } catch {}
  const action = String(body?.action || '');
  const actor = gate.user.id;
  const at = new Date().toISOString();

  /* ======================================================= PAYOUT DECISIONS */
  if (action === 'approve_payout' || action === 'reject_payout' || action === 'retry_payout') {
    const txId = Number(body.txId);
    if (!Number.isInteger(txId) || txId <= 0) return bad('Identifiant de retrait invalide.');

    // Read OUR row. The amount and the beneficiary come from here, never from
    // the request body.
    let row;
    try {
      const { data, error } = await admin
        .from('payment_transactions')
        .select('id,user_id,amount,status,direction,payment_method,gateway,phone,metadata')
        .eq('id', txId)
        .maybeSingle();
      if (error) throw error;
      row = data;
    } catch {
      return bad('Lecture du retrait impossible.', 500);
    }
    if (!row) return bad('Retrait introuvable.', 404);
    if (row.direction !== 'withdrawal') return bad('Cette opération n’est pas un retrait.', 409);

    /* ---------------------------------------------------------- APPROVE ---- */
    if (action === 'approve_payout') {
      // Only a row whose funds are already reserved may be closed as paid.
      // 'pending' means the debit never happened — closing it as success would
      // hand out money that was never taken from the balance.
      if (row.status !== 'processing') {
        return bad(
          row.status === 'success'
            ? 'Ce retrait est déjà marqué payé.'
            : `Impossible de confirmer un retrait au statut « ${row.status} ».`,
          409
        );
      }
      const note = text(body.note);
      // completeWithdrawal() claims processing → success atomically and issues
      // the player's receipt. It moves no balance: the debit already happened
      // when the player asked.
      const res = await completeWithdrawal(admin, txId);
      if (!res?.ok) return bad('La confirmation a échoué.', 500);

      await stampOps(admin, txId, { action: 'approve', by: actor, at, note: note || null });
      await logAdminAction(admin, actor, 'approve_payout', {
        txId, userId: row.user_id, amount: Number(row.amount), note: note || null,
      });
      return json({ ok: true, message: `Retrait #${txId} confirmé payé. Reçu émis.` });
    }

    /* ----------------------------------------------------------- REJECT ---- */
    if (action === 'reject_payout') {
      const reason = text(body.reason);
      if (reason.length < 3) return bad('Motif requis (3 caractères minimum) — il est journalisé.');
      if (row.status !== 'processing') {
        return bad(
          row.status === 'failed'
            ? 'Ce retrait est déjà refusé et remboursé.'
            : `Impossible de refuser un retrait au statut « ${row.status} ».`,
          409
        );
      }
      // A refusal is not a status flip: the player's money comes BACK, through
      // the same atomic adjust_balance() path that took it.
      const res = await refundWithdrawal(admin, txId);
      if (!res?.ok) return bad('Le remboursement a échoué — le retrait reste en cours. Réessayez.', 500);

      await stampOps(admin, txId, { action: 'reject', by: actor, at, note: reason });
      await logAdminAction(admin, actor, 'reject_payout', {
        txId, userId: row.user_id, amount: Number(row.amount), reason, refunded: !res.already,
      });
      return json({
        ok: true,
        message: res.already
          ? `Retrait #${txId} déjà clos.`
          : `Retrait #${txId} refusé — ${Math.round(Number(row.amount)).toLocaleString('fr-FR')} FCFA recrédités au joueur.`,
      });
    }

    /* ------------------------------------------------------------ RETRY ---- */
    // Re-ask the operator for a payout that is still in flight. The money state
    // does not change: the balance was debited at request time and stays
    // debited. A 'failed' row has ALREADY been refunded — retrying it would
    // have to debit the player again, which this route will not do silently.
    if (row.status !== 'processing') {
      return bad(
        row.status === 'failed' || row.status === 'cancelled'
          ? 'Ce retrait a été remboursé au joueur. Il doit refaire une demande — la relancer ici reprendrait l’argent sur son solde.'
          : `Impossible de relancer un retrait au statut « ${row.status} ».`,
        409
      );
    }

    const provider = getProvider(row.gateway || row.payment_method);
    if (!provider) return bad('Opérateur inconnu pour ce retrait.', 409);
    if (provider.mockBlocked) return bad('Paiements indisponibles (mode simulation bloqué en production).', 503);

    let result;
    try {
      result = await provider.requestPayout({
        amount: Number(row.amount),
        phone: row.phone,
        reference: String(txId),
        note: `PillarPayout retrait #${txId} (relance)`,
      });
    } catch {
      return bad('Opérateur injoignable. Réessayez.', 502);
    }

    const meta = (typeof row.metadata === 'object' && row.metadata) || {};
    await admin
      .from('payment_transactions')
      .update({
        gateway_transaction_id: result.providerRef || row.gateway_transaction_id || null,
        metadata: { ...meta, providerRef: result.providerRef || null, providerMessage: result.message || null },
      })
      .eq('id', txId);

    if (result.status === 'failed') {
      // The operator refused again → give the player their money back rather
      // than leaving it stranded in a row nobody owns.
      const refund = await refundWithdrawal(admin, txId);
      await stampOps(admin, txId, { action: 'retry_failed', by: actor, at, note: result.message || null });
      await logAdminAction(admin, actor, 'retry_payout', {
        txId, userId: row.user_id, amount: Number(row.amount), outcome: 'failed', refunded: refund?.ok === true,
      });
      return json({ ok: true, message: `Relance refusée par l’opérateur — solde recrédité au joueur.` });
    }

    if (result.status === 'success') {
      await completeWithdrawal(admin, txId);
      await stampOps(admin, txId, { action: 'retry_paid', by: actor, at, note: result.message || null });
      await logAdminAction(admin, actor, 'retry_payout', {
        txId, userId: row.user_id, amount: Number(row.amount), outcome: 'success',
      });
      return json({ ok: true, message: `Retrait #${txId} payé après relance. Reçu émis.` });
    }

    await stampOps(admin, txId, { action: 'retry_sent', by: actor, at, note: result.message || null });
    await logAdminAction(admin, actor, 'retry_payout', {
      txId, userId: row.user_id, amount: Number(row.amount), outcome: 'pending',
    });
    return json({ ok: true, message: `Relance envoyée à l’opérateur — retrait #${txId} toujours en cours.` });
  }

  /* ========================================================= KYC DECISIONS */
  if (action === 'kyc_verify' || action === 'kyc_reject') {
    const userId = String(body.userId || '').trim();
    if (!userId) return bad('userId requis.');
    const verify = action === 'kyc_verify';
    const reason = text(body.reason);
    if (!verify && reason.length < 3) {
      return bad('Motif de refus requis (3 caractères minimum) — le joueur le lira.');
    }

    const status = verify ? 'verified' : 'rejected';

    // 1) The submission file (auditable history of the decision).
    let fileMissing = false;
    try {
      const { error } = await admin
        .from('kyc_submissions')
        .update({
          status,
          reject_reason: verify ? null : reason,
          reviewed_by: actor,
          reviewed_at: at,
        })
        .eq('user_id', userId)
        .eq('status', 'pending');
      if (error) throw error;
    } catch (e) {
      if (isMissingKycTable(e)) fileMissing = true;
      else return bad('La mise à jour du dossier a échoué.', 500);
    }

    // 2) The gate itself. `is_verified` is kept in sync so anything still
    //    reading the legacy boolean agrees with kyc_status.
    try {
      const { error } = await admin
        .from('profiles')
        .update({
          kyc_status: status,
          is_verified: verify,
          kyc_reviewed_at: at,
          kyc_reviewed_by: actor,
          kyc_reject_reason: verify ? null : reason,
        })
        .eq('id', userId);
      if (error) throw error;
    } catch (e) {
      if (isMissingKycColumn(e)) {
        // 0012 not applied: the legacy boolean is still a real, enforceable
        // gate (lib/kyc.js falls back to it), so set that and say so.
        try {
          const { error } = await admin.from('profiles').update({ is_verified: verify }).eq('id', userId);
          if (error) throw error;
        } catch {
          return bad('La mise à jour du profil a échoué.', 500);
        }
      } else {
        return bad('La mise à jour du profil a échoué.', 500);
      }
    }

    // NEVER log the document. The decision, the actor and the reason only.
    await logAdminAction(admin, actor, action, { userId, verdict: status, reason: verify ? null : reason });

    return json({
      ok: true,
      message: verify
        ? 'Identité vérifiée — le joueur peut retirer.'
        : 'Vérification refusée — le joueur peut corriger et renvoyer.',
      degraded: fileMissing || undefined,
    });
  }

  return bad('Action inconnue.');
}
