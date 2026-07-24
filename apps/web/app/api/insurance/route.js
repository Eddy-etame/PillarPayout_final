// /api/insurance — bet insurance (basic / premium / elite).
//
// GET  ?betAmount=<n>  → the three insurance tiers priced for that stake
//                        (premium, coverage, total cost). Public, read-only.
// POST { betId?, insuranceType, betAmount }
//                      → buys a policy for the caller. Auth: Bearer token.
//
// Money integrity: the premium is debited ONLY through the adjust_balance()
// security-definer RPC. The house edge is transparent by construction — the
// premium rate always exceeds the coverage rate, and both are returned to the
// client so nothing is hidden. If the policy insert fails after the debit, the
// premium is refunded through the same RPC.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Rules ported verbatim from services/insuranceService.js.
const PREMIUM_RATE = { basic: 0.2, premium: 0.3, elite: 0.4 }; // % of stake charged
const COVERAGE_RATE = { basic: 0.4, premium: 0.6, elite: 0.8 }; // % of stake refunded on loss
const MIN_BET = 100; // FCFA — matches the game minimum
const MAX_BET = 100000; // FCFA — matches the game maximum
const TYPES = ['basic', 'premium', 'elite'];

const fail = (error, status, message) =>
  NextResponse.json(message ? { error, message } : { error }, { status });

const fcfa = (n) => `${String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FCFA`;
const round2 = (n) => Math.round(n * 100) / 100;

// Price every tier for a given stake (shared by GET and POST).
function priceOptions(betAmount) {
  return TYPES.map((type) => {
    const premiumRate = PREMIUM_RATE[type];
    const coverageRate = COVERAGE_RATE[type];
    const premium = round2(betAmount * premiumRate);
    const coverageAmount = round2(betAmount * coverageRate);
    return {
      type,
      premiumRate,
      coverageRate,
      premium,
      coverageAmount,
      totalCost: round2(betAmount + premium),
      valueForMoney: premium > 0 ? round2(coverageAmount / premium) : 0,
    };
  });
}

// ---------------------------------------------------------------------------
// GET — insurance options for a stake
// ---------------------------------------------------------------------------
export async function GET(req) {
  const { searchParams } = new URL(req.url);
  const betAmount = round2(Number(searchParams.get('betAmount') ?? searchParams.get('bet')));

  if (!Number.isFinite(betAmount) || betAmount <= 0) {
    return fail('bad_request', 400, 'Montant de mise invalide.');
  }
  if (betAmount < MIN_BET) {
    return NextResponse.json({
      available: false,
      reason: `La mise minimum pour une assurance est de ${fcfa(MIN_BET)}.`,
      betAmount,
      minBet: MIN_BET,
      maxBet: MAX_BET,
      options: [],
    });
  }
  if (betAmount > MAX_BET) {
    return NextResponse.json({
      available: false,
      reason: `La couverture maximum est de ${fcfa(MAX_BET)}.`,
      betAmount,
      minBet: MIN_BET,
      maxBet: MAX_BET,
      options: [],
    });
  }

  return NextResponse.json({
    available: true,
    betAmount,
    minBet: MIN_BET,
    maxBet: MAX_BET,
    options: priceOptions(betAmount),
  });
}

// ---------------------------------------------------------------------------
// POST — purchase a policy
// ---------------------------------------------------------------------------
export async function POST(req) {
  const admin = getSupabaseAdmin();
  if (!admin) return fail('unavailable', 503, "Service d'assurance indisponible.");

  // --- Authenticate -------------------------------------------------------
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return fail('unauthorized', 401, 'Connexion requise.');
  const { data: userData, error: authErr } = await admin.auth.getUser(token);
  const user = userData?.user;
  if (authErr || !user) return fail('unauthorized', 401, 'Connexion requise.');

  // --- Parse + validate body ---------------------------------------------
  let body;
  try {
    body = await req.json();
  } catch {
    return fail('bad_request', 400, 'Requête invalide.');
  }

  const insuranceType = body?.insuranceType;
  if (!TYPES.includes(insuranceType)) {
    return fail('invalid_type', 400, "Type d'assurance invalide.");
  }

  const betAmount = round2(Number(body?.betAmount));
  if (!Number.isFinite(betAmount) || betAmount <= 0) {
    return fail('bad_request', 400, 'Montant de mise invalide.');
  }
  if (betAmount < MIN_BET) {
    return fail('below_minimum', 400, `La mise minimum pour une assurance est de ${fcfa(MIN_BET)}.`);
  }
  if (betAmount > MAX_BET) {
    return fail('above_maximum', 400, `La couverture maximum est de ${fcfa(MAX_BET)}.`);
  }

  // Optional link to a specific bet (bet_insurance.bet_id is nullable).
  let betId = null;
  if (body?.betId !== undefined && body?.betId !== null && body?.betId !== '') {
    betId = Number(body.betId);
    if (!Number.isInteger(betId) || betId <= 0) {
      return fail('bad_request', 400, 'Identifiant de mise invalide.');
    }
  }

  const premiumRate = PREMIUM_RATE[insuranceType];
  const coverageRate = COVERAGE_RATE[insuranceType];
  const premium = round2(betAmount * premiumRate);
  const coverageAmount = round2(betAmount * coverageRate);

  // --- Charge the premium via adjust_balance() ---------------------------
  const ref = betId ? `insurance:bet:${betId}` : `insurance:${insuranceType}`;
  const { data: newBalance, error: payErr } = await admin.rpc('adjust_balance', {
    p_user: user.id,
    p_delta: -premium,
    p_type: 'insurance_premium',
    p_ref: ref,
  });
  if (payErr) {
    const msg = String(payErr.message || '').toLowerCase();
    if (msg.includes('insufficient')) {
      return fail('insufficient_funds', 402, 'Solde insuffisant pour la prime.');
    }
    return fail('server_error', 500, "Échec de l'achat de l'assurance.");
  }

  // --- Record the policy (refund the premium on failure) -----------------
  const { data: policy, error: insErr } = await admin
    .from('bet_insurance')
    .insert({
      user_id: user.id,
      bet_id: betId,
      insurance_type: insuranceType,
      bet_amount: betAmount,
      premium_amount: premium,
      coverage_rate: coverageRate,
      coverage_amount: coverageAmount,
      games_count: 1,
      games_remaining: 1,
      status: 'active',
    })
    .select('id')
    .single();

  if (insErr || !policy) {
    await admin.rpc('adjust_balance', {
      p_user: user.id,
      p_delta: premium,
      p_type: 'insurance_premium_refund',
      p_ref: ref,
    });
    return fail('server_error', 500, "Échec de l'achat de l'assurance.");
  }

  return NextResponse.json({
    ok: true,
    insuranceId: policy.id,
    insuranceType,
    betAmount,
    premium,
    premiumRate,
    coverageRate,
    coverageAmount,
    newBalance,
  });
}
