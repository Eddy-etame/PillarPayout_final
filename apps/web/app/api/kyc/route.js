// ============================================================================
// /api/kyc — vérification d'identité (le joueur)
// ----------------------------------------------------------------------------
//   GET  → { status, enforced, submission, canSubmit, ready }
//          `submission` is the caller's LAST file, already redacted: the
//          document number is masked and the full name / date of birth are NOT
//          returned. A player does not need us to read their own ID back to
//          them, and a JSON response is a thing that ends up in logs.
//   POST → submit (or re-submit after a rejection). Writes ONE row in
//          kyc_submissions and moves profiles.kyc_status to 'pending'.
//
// Auth: Bearer <supabase access token> → admin.auth.getUser(token). The user id
// is taken from the TOKEN, never from the body — a client-supplied identity is
// exactly the thing this endpoint exists to prevent.
//
// MONEY: this route never touches a balance. It changes a gate, not an amount.
//
// PRIVACY: identity fields are written to kyc_submissions and never appear in a
// console line, an admin_logs entry, or a response body. See lib/kyc.js.
// ============================================================================
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  kycRequired,
  kycStatusOf,
  readKycStatus,
  validateKycSubmission,
  maskIdNumber,
  isMissingKycColumn,
  isMissingKycTable,
  KYC_MIGRATION_HINT,
} from '@/lib/kyc';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => NextResponse.json(body, { status });

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

/** The only shape of a submission that may leave the server. */
function shapeSubmission(row) {
  if (!row) return null;
  return {
    id: row.id,
    status: row.status,
    idType: row.id_type,
    idNumberMasked: maskIdNumber(row.id_number),
    city: row.city ?? null,
    rejectReason: row.reject_reason ?? null,
    provider: row.provider ?? 'manual',
    createdAt: row.created_at ?? null,
    reviewedAt: row.reviewed_at ?? null,
    // NOT returned, on purpose: full_name, date_of_birth, raw id_number, phone.
  };
}

/* ----------------------------------------------------------------------- GET */
export async function GET(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service indisponible.' }, 503);

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const status = await readKycStatus(admin, user.id);

  let submission = null;
  let ready = true; // is migration 0012 deployed?
  try {
    const { data, error } = await admin
      .from('kyc_submissions')
      .select('id,status,id_type,id_number,city,reject_reason,provider,created_at,reviewed_at')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      if (isMissingKycTable(error)) ready = false;
    } else {
      submission = shapeSubmission(data);
    }
  } catch {
    ready = false;
  }

  return json({
    ok: true,
    ready,
    enforced: kycRequired(),
    status: status === 'unknown' ? 'unverified' : status,
    submission,
    // A player may submit when they have never been verified, or after a
    // refusal. 'pending' means the file is on the operator's desk — resubmitting
    // would create a second queue entry for the same person.
    canSubmit: ready && (status === 'unverified' || status === 'rejected'),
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

  const v = validateKycSubmission(body);
  if (!v.ok) return json({ error: v.error, field: v.field }, 400);

  // Re-read state server-side: the client's idea of its own status is a hint.
  const status = await readKycStatus(admin, user.id);
  if (status === 'verified') {
    return json({ error: 'Votre identité est déjà vérifiée.', status }, 409);
  }
  if (status === 'pending') {
    return json({ error: 'Une vérification est déjà en cours d’examen.', status }, 409);
  }
  if (status === 'unknown') {
    return json({ error: 'Vérification indisponible. Réessayez dans un instant.' }, 503);
  }

  // ---- write the file ------------------------------------------------------
  // A real provider (Smile ID / Dojah / INTOUCH) would be called HERE, between
  // validation and insert: its verdict would set `status` directly, `provider` /
  // `provider_ref` would carry the reference, and the identity columns would be
  // written null. Everything downstream already reads only `kyc_status`.
  let insertedId = null;
  try {
    const { data, error } = await admin
      .from('kyc_submissions')
      .insert({ user_id: user.id, ...v.value, status: 'pending', provider: 'manual' })
      .select('id')
      .single();
    if (error) throw error;
    insertedId = data?.id ?? null;
  } catch (e) {
    if (isMissingKycTable(e)) return json({ error: KYC_MIGRATION_HINT }, 503);
    // 23505 = the partial unique index: a pending row already exists.
    if (String(e?.code) === '23505') {
      return json({ error: 'Une vérification est déjà en cours d’examen.', status: 'pending' }, 409);
    }
    return json({ error: 'L’envoi de la vérification a échoué.' }, 500);
  }

  // ---- move the profile gate to 'pending' ---------------------------------
  // Service-role write: the 0012 trigger forbids a player from touching this.
  try {
    const { error } = await admin
      .from('profiles')
      .update({ kyc_status: 'pending', kyc_submitted_at: new Date().toISOString(), kyc_reject_reason: null })
      .eq('id', user.id);
    if (error && !isMissingKycColumn(error)) throw error;
  } catch {
    // The submission row exists and is what the admin queue reads; a failed
    // profile flip is recoverable and must not lose the player's work.
    console.error('[kyc] profile state not advanced to pending for a submitted file');
  }

  return json({
    ok: true,
    status: 'pending',
    submissionId: insertedId,
    message: 'Vérification envoyée. Nous examinons votre dossier — vous serez notifié dès validation.',
  });
}
