// ============================================================================
// PillarPayout — KYC gate on withdrawals (payments-side adapter)
// ----------------------------------------------------------------------------
// Cameroon AML sits under CEMAC/COBAC + GABAC: identity must be verified before
// a payout, not merely at signup. INTOUCH and the settlement bank both enforce
// this on their side, so an unverified cashout is a compliance breach AND a
// rejected transaction. This is the switch that makes it real.
//
//   KYC_REQUIRED=0 (default)  demo / pre-licence: no gate.
//   KYC_REQUIRED=1            a withdrawal requires a VERIFIED identity.
//
// Deliberately gated on WITHDRAWAL, not deposit: taking a player's money and
// then refusing to give it back is the one failure mode that must never happen,
// so the check runs BEFORE the balance is debited and before any operator call.
//
// ─────────────────────────────────────────────────────────────────────────────
// THIS FILE IS A THIN ADAPTER — the state machine lives in lib/kyc.js.
//
// ONE gate, one set of French messages, one fail-closed rule. A second copy of
// the logic here is exactly how a compliance control drifts out of sync with
// the screen that shows the player their status: the profile would say
// "vérification en cours" while the payout route still answered "non vérifié".
// Everything below only translates the shared verdict into the { ok, code }
// shape the payments routes already switch on, and adds the account-suspension
// check, which is a payments concern rather than an identity one.
//
// The gate now understands the full state machine (unverified / pending /
// verified / rejected), not just a boolean: 'pending' gets its own code so the
// wallet can say "on examine votre dossier" instead of "vérifiez-vous", which
// is the difference between a player waiting and a player filing a complaint.
//
// `kyc_status` is set by an admin in /admin → Paiements (or, once wired, an
// identity provider's webhook). It is never writable from the browser: the
// column sits behind RLS *and* behind the migration-0012 trigger that rejects
// any client write to it.
// ─────────────────────────────────────────────────────────────────────────────
import { kycGateForWithdrawal, kycRequired as identityGateArmed } from '@/lib/kyc';

/** True when the identity gate is armed. Env only; default OFF for the demo. */
export function kycRequired() {
  return identityGateArmed();
}

/**
 * Verify the player may cash out.
 * @returns {Promise<{ok:boolean, code?:string, status?:string, message?:string}>}
 *   ok                       — gate off, or identity verified
 *   code 'account_blocked'   — the account is suspended
 *   code 'kyc_required'      — armed, and the player has never verified (or was
 *                              refused and has not resubmitted)
 *   code 'kyc_pending'       — armed, and the file is on the operator's desk
 *   code 'kyc_unavailable'   — armed and we could not read the profile. FAIL
 *                              CLOSED: an unreadable profile must not become a
 *                              free pass past a compliance control.
 *
 * `status` carries the raw state ('unverified' | 'pending' | 'rejected' |
 * 'verified') so a caller can render the right next step without re-querying.
 * `message` is the player-facing French sentence for that exact state.
 */
export async function checkKyc(admin, userId) {
  if (!kycRequired()) return { ok: true };
  if (!admin || !userId) return { ok: false, code: 'kyc_unavailable' };

  // Suspension first — a blocked account may not move money whatever its
  // identity state, and "compte suspendu" is the more useful message.
  try {
    const { data, error } = await admin
      .from('profiles')
      .select('is_blocked')
      .eq('id', userId)
      .maybeSingle();
    if (error || !data) return { ok: false, code: 'kyc_unavailable' };
    if (data.is_blocked === true) return { ok: false, code: 'account_blocked' };
  } catch {
    return { ok: false, code: 'kyc_unavailable' };
  }

  const gate = await kycGateForWithdrawal(admin, userId);
  if (gate.ok) return { ok: true, status: gate.status };

  const code =
    gate.code === 'kyc_unavailable'
      ? 'kyc_unavailable'
      : gate.status === 'pending'
        ? 'kyc_pending'
        : 'kyc_required';

  return { ok: false, code, status: gate.status, message: gate.error };
}
