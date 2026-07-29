// ============================================================================
// PillarPayout — KYC (vérification d'identité)
// ----------------------------------------------------------------------------
// One module, three jobs:
//   • the STATE MACHINE (unverified → pending → verified | rejected) and its
//     French labels, shared by /profile, /wallet and the admin console;
//   • VALIDATION of what a player submits — done here so the route, the admin
//     view and any future provider adapter agree on what a valid file is;
//   • the GATE: `kycGateForWithdrawal()`, the single function that decides
//     whether money may leave. /api/payments/withdraw calls it and nothing else.
//
// ─────────────────────────────────────────────────────────────────────────────
// THE GATE IS ON THE WITHDRAWAL, NOT ON PLAY.
// A player deposits, plays and wins untouched. Identity is asked for exactly
// once — when money is about to leave the house. That is where the obligation
// sits, and it is the only moment the friction is acceptable to the player.
//
// KYC_REQUIRED (env) — DEFAULT OFF.
//   unset / '0' → the gate reports `enforced:false` and lets the withdrawal
//                 through. This is what keeps mock/demo testing usable today.
//   '1'         → HARD REFUSAL for anyone not `verified`. This is the real-money
//                 setting; flip it in the same breath as PAYMENTS_MODE.
//
// FAIL CLOSED. When the gate is enforced and the profile cannot be read (RLS
// error, migration 0012 not applied, network blip), the answer is NO. A
// verification system that opens on failure is not a verification system.
//
// PRIVACY. Nothing in this file logs, returns or forwards `full_name`,
// `date_of_birth` or `id_number`. The admin queue receives a MASKED document
// number (`maskIdNumber`) — an operator can match a card in their hand without
// the console ever rendering, caching or screenshotting a full national ID.
// ─────────────────────────────────────────────────────────────────────────────
//
// WHAT A REAL KYC PROVIDER REPLACES
// ---------------------------------
// Today `provider` is 'manual': a human reads the details in /admin and decides.
// With a real provider (Smile ID / Dojah in Cameroon, or INTOUCH's own KYC once
// the MINAT licence exists) only ONE function changes — `submitKyc()` would,
// after validating, call the provider SDK and store the returned verification id
// in `provider_ref`, set `status` straight from their verdict, and NULL OUT
// full_name / date_of_birth / id_number (the provider becomes the system of
// record). The gate, the profile state machine, the admin queue and the
// withdrawal route stay exactly as they are — they only ever read `kyc_status`.
// ============================================================================

/* ------------------------------------------------------------------ states */
export const KYC_STATUSES = Object.freeze(['unverified', 'pending', 'verified', 'rejected']);

export const KYC_LABELS = Object.freeze({
  unverified: { label: 'Non vérifié', tone: 'default' },
  pending: { label: 'Vérification en cours', tone: 'gold' },
  verified: { label: 'Vérifié', tone: 'mint' },
  rejected: { label: 'Vérification refusée', tone: 'crash' },
});

export const ID_TYPES = Object.freeze([
  { value: 'cni', label: "Carte nationale d'identité (CNI)" },
  { value: 'passport', label: 'Passeport' },
  { value: 'permis', label: 'Permis de conduire' },
]);
const ID_TYPE_SET = new Set(ID_TYPES.map((t) => t.value));

/** Human, French, one line. Used by /profile, /wallet and the admin queue. */
export function kycLabel(status) {
  return (KYC_LABELS[status] || KYC_LABELS.unverified).label;
}
export function kycTone(status) {
  return (KYC_LABELS[status] || KYC_LABELS.unverified).tone;
}

/**
 * The truth of a profile row, whatever schema is deployed.
 *
 * Reads `kyc_status` (migration 0012). Falls back to the legacy `is_verified`
 * boolean (0001) so the gate is ENFORCEABLE on the schema that is live right
 * now, before 0012 is applied — a verified account stays verified, everyone
 * else is 'unverified'. Never invents 'verified'.
 */
export function kycStatusOf(profile) {
  if (!profile) return 'unverified';
  const raw = String(profile.kyc_status || '').toLowerCase();
  if (KYC_STATUSES.includes(raw)) return raw;
  return profile.is_verified === true ? 'verified' : 'unverified';
}

/* ------------------------------------------------------------------- flags */
/** Is the withdrawal gate armed? Env-only, default OFF so mock testing works. */
export function kycRequired() {
  const v = String(process.env.KYC_REQUIRED ?? '').toLowerCase().trim();
  return v === '1' || v === 'true' || v === 'yes';
}

/** Legal minimum age in Cameroon for gaming. Also enforced by the age gate. */
export const KYC_MIN_AGE = 18;

/* -------------------------------------------------------------- validation */
const NAME_MIN = 3;
const NAME_MAX = 80;
const ID_MIN = 5;
const ID_MAX = 24;
const CITY_MAX = 60;

const clean = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Years between `dob` and now, or null when the date is unusable. */
export function ageFromDob(dob) {
  const t = Date.parse(`${dob}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const now = new Date();
  let age = now.getUTCFullYear() - d.getUTCFullYear();
  const m = now.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) age -= 1;
  return age;
}

/**
 * Validate a submission. Returns { ok, value } or { ok:false, field, error }
 * with the error already written in French — the route relays it verbatim, so
 * there is exactly one wording of every rule in the codebase.
 */
export function validateKycSubmission(body = {}) {
  const fullName = clean(body.fullName, NAME_MAX);
  if (fullName.length < NAME_MIN) {
    return { ok: false, field: 'fullName', error: 'Entrez votre nom complet, tel qu’il figure sur votre pièce.' };
  }
  // A name is letters, spaces, apostrophes and hyphens. Digits here mean a typo
  // or a paste of the wrong field.
  if (!/^[\p{L}][\p{L}\s'’.-]*$/u.test(fullName)) {
    return { ok: false, field: 'fullName', error: 'Le nom ne doit contenir que des lettres.' };
  }

  const dob = String(body.dateOfBirth || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) {
    return { ok: false, field: 'dateOfBirth', error: 'Date de naissance invalide (AAAA-MM-JJ).' };
  }
  const age = ageFromDob(dob);
  if (age == null || age > 120) {
    return { ok: false, field: 'dateOfBirth', error: 'Date de naissance invalide.' };
  }
  if (age < KYC_MIN_AGE) {
    return { ok: false, field: 'dateOfBirth', error: `Vous devez avoir ${KYC_MIN_AGE} ans révolus pour retirer.` };
  }

  const idType = String(body.idType || '').trim().toLowerCase();
  if (!ID_TYPE_SET.has(idType)) {
    return { ok: false, field: 'idType', error: 'Choisissez le type de pièce d’identité.' };
  }

  const idNumber = clean(body.idNumber, ID_MAX).toUpperCase().replace(/\s/g, '');
  if (idNumber.length < ID_MIN) {
    return { ok: false, field: 'idNumber', error: 'Numéro de pièce trop court.' };
  }
  if (!/^[A-Z0-9-]+$/.test(idNumber)) {
    return { ok: false, field: 'idNumber', error: 'Le numéro de pièce ne doit contenir que des lettres et des chiffres.' };
  }

  const city = clean(body.city, CITY_MAX);
  if (city && !/^[\p{L}][\p{L}\s'’.-]*$/u.test(city)) {
    return { ok: false, field: 'city', error: 'Ville invalide.' };
  }

  // Phone: same shape as the payments rails (9 local digits, +237 stripped).
  const phoneDigits = String(body.phone || '').replace(/\D/g, '');
  const phone = phoneDigits.startsWith('237') ? phoneDigits.slice(3) : phoneDigits;
  if (phone && (phone.length < 9 || phone.length > 12)) {
    return { ok: false, field: 'phone', error: 'Numéro de téléphone invalide.' };
  }

  return {
    ok: true,
    value: {
      full_name: fullName,
      date_of_birth: dob,
      id_type: idType,
      id_number: idNumber,
      id_country: 'CM',
      city: city || null,
      phone: phone || null,
    },
  };
}

/**
 * "1234567890" → "•••••7890". The ONLY form of a document number that may reach
 * a screen, a log line or a JSON response. Enough for an operator to match the
 * card a player is holding; useless to anyone who screenshots the console.
 */
export function maskIdNumber(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (s.length <= 4) return '•'.repeat(s.length);
  return `${'•'.repeat(Math.min(6, s.length - 4))}${s.slice(-4)}`;
}

/* -------------------------------------------------------------------- gate */
/**
 * THE WITHDRAWAL GATE. The only place that answers "may this money leave?".
 *
 * @param admin  service-role Supabase client (server only)
 * @param userId
 * @returns {Promise<{ok:boolean, enforced:boolean, status:string, code?:string, error?:string, httpStatus?:number}>}
 *
 * ok:false is a HARD REFUSAL — the caller must return before any row is written
 * and before any balance is touched.
 */
export async function kycGateForWithdrawal(admin, userId) {
  // Disarmed (default). Report the status for the UI, never block.
  if (!kycRequired()) {
    return { ok: true, enforced: false, status: await readKycStatus(admin, userId) };
  }

  const status = await readKycStatus(admin, userId);

  if (status === 'verified') return { ok: true, enforced: true, status };

  // FAIL CLOSED. Unreadable profile → refuse, and say so honestly.
  if (status === 'unknown') {
    return {
      ok: false,
      enforced: true,
      status,
      code: 'kyc_unavailable',
      error: 'Vérification d’identité indisponible. Réessayez dans un instant.',
      httpStatus: 503,
    };
  }

  const errors = {
    pending: 'Votre vérification d’identité est en cours d’examen. Le retrait sera possible dès qu’elle sera validée.',
    rejected: 'Votre vérification d’identité a été refusée. Corrigez vos informations depuis votre profil avant de retirer.',
    unverified: 'Vérification d’identité requise avant tout retrait. Elle prend deux minutes depuis votre profil.',
  };

  return {
    ok: false,
    enforced: true,
    status,
    code: `kyc_${status}`,
    error: errors[status] || errors.unverified,
    httpStatus: 403,
  };
}

/**
 * Read kyc_status for a user. Returns 'unknown' when the row cannot be read —
 * the caller treats that as a refusal (fail closed).
 *
 * Tolerates a database where migration 0012 has not been applied yet: the first
 * SELECT names kyc_status, and on a missing-column error it retries with the
 * legacy is_verified boolean. This is what makes the gate enforceable today.
 */
export async function readKycStatus(admin, userId) {
  if (!admin || !userId) return 'unknown';
  try {
    const { data, error } = await admin
      .from('profiles')
      .select('kyc_status,is_verified')
      .eq('id', userId)
      .maybeSingle();
    if (!error && data) return kycStatusOf(data);
    if (error && !isMissingKycColumn(error)) return 'unknown';
  } catch {
    /* fall through to the legacy read */
  }
  try {
    const { data, error } = await admin
      .from('profiles')
      .select('is_verified')
      .eq('id', userId)
      .maybeSingle();
    if (error || !data) return 'unknown';
    return kycStatusOf(data);
  } catch {
    return 'unknown';
  }
}

/** True when the error is "this database has not had 0012 applied yet". */
export function isMissingKycColumn(error) {
  const msg = String(error?.message || '');
  const code = String(error?.code || '');
  return code === '42703' || code === 'PGRST204' || /kyc_status/i.test(msg);
}

/** True when the error is "kyc_submissions does not exist" (0012 not applied). */
export function isMissingKycTable(error) {
  const code = String(error?.code || '');
  const msg = String(error?.message || '');
  return code === 'PGRST205' || code === '42P01' || /kyc_submissions/i.test(msg);
}

export const KYC_MIGRATION_HINT =
  'Vérification d’identité non déployée — appliquez la migration 0012_kyc.sql.';
