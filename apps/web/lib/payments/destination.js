// ============================================================================
// lib/payments/destination.js — WHERE A WITHDRAWAL IS ALLOWED TO GO.
// SERVER ONLY. Never import from client code.
// ----------------------------------------------------------------------------
// THE SAME-NUMBER RULE.
//
// A player may cash out to exactly ONE destination: the Mobile Money wallet
// they already proved they control. They do not get to type a payee. The
// withdrawal screen shows the number; it does not offer a field.
//
// Why this is not a UX preference but the design:
//
//   • AML. Funds must return to their source. "Deposit from wallet A, withdraw
//     to wallet B" is the single most common laundering pattern in mobile-money
//     gaming, and the one an INTOUCH/MINAT compliance review looks for first.
//     Structurally refusing an arbitrary payee removes the entire class.
//   • Account takeover. If a stolen session can name the payee, the balance is
//     gone in one request. If the payee is fixed to the wallet that funded the
//     account, a thief can only pay the victim.
//   • Support cost. A typo'd MSISDN is an irreversible transfer to a stranger.
//     No typing, no typo.
//
// ----------------------------------------------------------------------------
// HOW THE DESTINATION IS ESTABLISHED — derived, never stored, never client-set
// ----------------------------------------------------------------------------
// There is deliberately NO `profiles.payout_phone` column to be tampered with,
// mis-migrated or "helpfully" updated by a future settings screen. The
// destination is DERIVED, on every request, from facts that already exist and
// that the player cannot forge:
//
//   1. FUNDING SOURCE (authoritative) — the phone and gateway of their EARLIEST
//      settled deposit. The operator confirmed that wallet paid us; that is
//      proof of control, and it is the source of funds AML wants the money to
//      return to. Earliest, not latest: otherwise a fresh 1 000 FCFA deposit
//      from a mule wallet would re-point the payout of a whole balance.
//
//   2. OTP-VERIFIED PHONE (fallback) — auth.users.phone with phone_confirmed_at
//      set. The player received an SMS code on that SIM. Used only when there is
//      no settled deposit yet, which in practice cannot coexist with a legitimate
//      withdrawal (the withdrawal gate demands ≥1 real-money bet, and real money
//      only enters by deposit) — it is here so an ops credit or a future rail
//      still has a lawful destination.
//
//   3. NOTHING → the withdrawal is refused with an honest instruction, not an
//      error. "Deposit from your Mobile Money number first" is a true statement
//      of what is missing.
//
// Because it is derived, it is also self-healing: it cannot drift out of sync
// with the payment history, and there is no write path for an attacker to take.
// ============================================================================
import { cleanPhone, resolveProviderKey } from './providers';

/* --------------------------------------------------------------- operators */
// Cameroon MSISDN ranges. Used ONLY to label a number whose operator we do not
// already know from a settled deposit — never to override a known gateway.
// Unknown prefixes return null and the caller degrades honestly rather than
// guessing an operator and pushing money at the wrong rail.
const MTN_PREFIXES = ['67', '650', '651', '652', '653', '654', '680', '681', '682', '683', '684'];
const ORANGE_PREFIXES = ['69', '655', '656', '657', '658', '659', '685', '686', '687', '688', '689'];

export function inferOperator(phone) {
  const d = cleanPhone(phone);
  if (d.length < 9) return null;
  // Longest prefix first so '650' beats a hypothetical '65'.
  const hit = (list) => list.some((p) => d.startsWith(p));
  if (hit(ORANGE_PREFIXES)) return 'orange';
  if (hit(MTN_PREFIXES)) return 'mtn';
  return null;
}

export const GATEWAY_LABEL = {
  mtn: 'MTN Mobile Money',
  orange: 'Orange Money',
};

/**
 * Canonical PLAYER-FACING operator, or null. Unlike resolveProviderKey this
 * refuses 'intouch': the aggregator is a rail, not a wallet, and a payout
 * destination labelled "INTOUCH" would be meaningless to the player and
 * unroutable to a SIM.
 */
export function operatorOf(input) {
  const k = resolveProviderKey(input);
  return k === 'mtn' || k === 'orange' ? k : null;
}

/**
 * Display form of the destination. Shows enough for the player to recognise
 * their own wallet ("677 ••• 56" — yes, that's mine) and not enough for a
 * shoulder-surfer or a leaked log to reconstruct the MSISDN.
 */
export function maskPhone(phone) {
  const d = cleanPhone(phone);
  if (d.length < 6) return '•••';
  return `${d.slice(0, 3)} ••• ${d.slice(-2)}`;
}

/**
 * Resolve the ONE destination this user may withdraw to.
 *
 * @param {object} admin  service-role Supabase client
 * @param {object} user   the authenticated auth.users record (from auth.getUser)
 * @returns {Promise<{ok:true, phone:string, gateway:'mtn'|'orange', source:'funding'|'otp',
 *                    label:string, masked:string, inferred:boolean}
 *                 | {ok:false, code:'no_destination'|'unknown_operator'}>}
 */
export async function resolvePayoutDestination(admin, user) {
  // 1) Source of funds — the earliest deposit the operator actually settled.
  const { data: funding } = await admin
    .from('payment_transactions')
    .select('phone, gateway, payment_method, created_at')
    .eq('user_id', user.id)
    .eq('direction', 'deposit')
    .eq('status', 'success')
    .not('phone', 'is', null)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();

  if (funding?.phone) {
    const phone = cleanPhone(funding.phone);
    // `payment_method` is the PLAYER'S network and survives the rail switch
    // (PAYMENTS_RAIL=intouch keeps method='mtn_mobile_money' and only moves
    // `gateway` to 'intouch'). Read it first, so the destination the player sees
    // is their operator and never our plumbing. `gateway` is the fallback for
    // rows written before the rail existed; prefix inference is the last resort.
    const known = operatorOf(funding.payment_method) || operatorOf(funding.gateway);
    const gateway = known || inferOperator(phone);
    if (phone && gateway) {
      return {
        ok: true,
        phone,
        gateway,
        source: 'funding',
        label: GATEWAY_LABEL[gateway],
        masked: maskPhone(phone),
        inferred: !known,
      };
    }
  }

  // 2) OTP-verified SIM. Only counts when Supabase actually confirmed the code —
  // an unconfirmed phone on the auth record is a claim, not a proof.
  const authPhone = user?.phone ? cleanPhone(user.phone) : '';
  const confirmed = Boolean(user?.phone_confirmed_at);
  if (authPhone && confirmed) {
    const gateway = inferOperator(authPhone);
    if (!gateway) return { ok: false, code: 'unknown_operator' };
    return {
      ok: true,
      phone: authPhone,
      gateway,
      source: 'otp',
      label: GATEWAY_LABEL[gateway],
      masked: maskPhone(authPhone),
      inferred: true,
    };
  }

  return { ok: false, code: 'no_destination' };
}

export default { resolvePayoutDestination, maskPhone, inferOperator, GATEWAY_LABEL };
