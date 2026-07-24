// /api/referral — parrainage / système ambassadeur.
//
//   POST → applique un code de parrainage sur le compte du nouveau joueur :
//          renseigne profiles.referred_by et crée une ligne `referrals` (status 'pending').
//          Fait tourner les garde-fous anti-abus (lib/fraud) : auto-parrainage,
//          multi-comptes même appareil / même IP, capture d'empreinte device+IP.
//   GET  → renvoie les stats d'un ambassadeur (clics / inscriptions / actifs / gains)
//          + les règles du programme (mise minimale, bonus, délai de paiement).
//
// Modèle d'auth : Bearer <supabase access token> → admin.auth.getUser(token).
// Intégrité argent réel : AUCUN gain n'est crédité ici. La récompense de parrainage
// ne se débloque qu'après validation (mise minimale) PUIS le délai de paiement, via
// adjust_balance() côté serveur de jeu — jamais un écriture directe de solde.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import {
  FRAUD_CONFIG,
  captureSignals,
  recordSignal,
  evaluateReferral,
  wagerProgress,
  isPayoutWindowElapsed,
} from '@/lib/fraud';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => NextResponse.json(body, { status });

// FCFA formaté fr-CM sans dépendre de l'ICU du runtime → "12 500 FCFA".
function formatFcfa(value) {
  const n = Math.round(Number(value) || 0);
  const grouped = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${n < 0 ? '-' : ''}${grouped} FCFA`;
}

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

// Rejection messages (French) for a blocked link — kept vague on purpose so we
// don't hand fraudsters a map of exactly which signal tripped.
const BLOCK_MESSAGE = {
  self_referral: 'Vous ne pouvez pas utiliser votre propre code.',
  same_device: 'Ce parrainage ne peut pas être validé sur cet appareil.',
  device_multi: 'Ce parrainage ne peut pas être validé sur cet appareil.',
  same_ip: 'Ce parrainage ne peut pas être validé depuis cette connexion.',
  default: 'Ce parrainage ne peut pas être validé.',
};

// Insert the referral row, tolerating a DB where migration 0003 (the fraud
// columns) hasn't been applied yet: retry with the legacy column set.
async function insertReferral(admin, base, extra) {
  let { error } = await admin.from('referrals').insert({ ...base, ...extra });
  if (error && (error.code === '42703' || /column .* does not exist/i.test(error.message || ''))) {
    ({ error } = await admin.from('referrals').insert(base));
  }
  return error;
}

/* ---------------------------------------------------------------------- POST */
// Body: { code, fingerprint? }. L'utilisateur authentifié = le nouveau filleul.
export async function POST(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service de parrainage indisponible.' }, 503);

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'Requête invalide.' }, 400);
  }

  const code = String(body?.code || '').trim().toLowerCase();
  if (!code) return json({ error: 'Code de parrainage requis.' }, 400);

  // Capture the device + IP fingerprint of the FILLEUL from this very request.
  const signals = captureSignals(request, body);
  // Record it up-front (event 'referral') so the cross-checks below and future
  // links have this observation on file. Best effort — never blocks the flow.
  await recordSignal(admin, { userId: user.id, event: 'referral', signals });

  // --- Le filleul : doit exister et ne pas déjà être parrainé (parrainage unique) ---
  const { data: me, error: meErr } = await admin
    .from('profiles')
    .select('id, referred_by, referral_code, created_at')
    .eq('id', user.id)
    .maybeSingle();
  if (meErr) return json({ error: 'Erreur serveur.' }, 500);
  if (!me) return json({ error: 'Profil introuvable.' }, 404);
  if (me.referred_by) return json({ error: 'Vous avez déjà utilisé un code de parrainage.' }, 409);

  // Anti-abus : on ne peut pas se parrainer soi-même (garde-fou immédiat).
  if (me.referral_code && me.referral_code.toLowerCase() === code) {
    return json({ error: BLOCK_MESSAGE.self_referral }, 400);
  }

  // --- Résoudre le parrain via son referral_code ---
  const { data: referrer, error: refErr } = await admin
    .from('profiles')
    .select('id, username, is_ambassador')
    .eq('referral_code', code)
    .maybeSingle();
  if (refErr) return json({ error: 'Erreur serveur.' }, 500);
  if (!referrer) return json({ error: 'Code de parrainage invalide.' }, 404);
  if (referrer.id === user.id) {
    return json({ error: BLOCK_MESSAGE.self_referral }, 400);
  }

  // --- ANTI-ABUS : le verdict (auto-parrainage / même appareil / même IP / farming) ---
  const verdict = await evaluateReferral(admin, {
    referrerId: referrer.id,
    referredId: user.id,
    signals,
  });

  if (verdict.decision === 'block') {
    // Audit trail for review; ignore failures (admin_logs may be absent).
    admin
      .from('admin_logs')
      .insert({
        action: 'referral_blocked',
        details: { referrer: referrer.id, referred: user.id, code, reason: verdict.reason, flags: verdict.flags },
      })
      .then(
        () => {},
        () => {}
      );
    return json(
      { error: BLOCK_MESSAGE[verdict.reason] || BLOCK_MESSAGE.default, blocked: true, reason: verdict.reason },
      403
    );
  }

  const flagged = verdict.decision === 'flag';
  const flagReason = flagged ? verdict.reason : null;

  // --- Lier le filleul au parrain (garde-fou concurrence : n'écrase jamais un lien) ---
  const { error: linkErr } = await admin
    .from('profiles')
    .update({ referred_by: referrer.id })
    .eq('id', user.id)
    .is('referred_by', null);
  if (linkErr) return json({ error: 'Erreur serveur.' }, 500);

  // --- Créer la ligne de parrainage (status 'pending', reward 0) ---
  // Elle reste 'pending' jusqu'à ce que le filleul atteigne la mise minimale
  // (qualify_referral côté serveur de jeu → status 'qualified', reward_unlock_at
  // = now()+délai). Puis pay_referral crédite le parrain APRÈS le délai, via
  // adjust_balance(). Une ligne `flagged` ne se paie JAMAIS automatiquement.
  const insErr = await insertReferral(
    admin,
    {
      referrer_id: referrer.id,
      referred_id: user.id,
      code,
      status: 'pending',
      reward_amount: 0,
    },
    {
      referred_ip_hash: signals.ipHash,
      referred_device_hash: signals.deviceHash,
      flagged,
      flag_reason: flagReason,
      min_wager_required: FRAUD_CONFIG.minWager,
    }
  );
  if (insErr) {
    // unique(referred_id) → le filleul est déjà enregistré (course concurrente).
    if (insErr.code === '23505') {
      return json({ ok: true, alreadyApplied: true, referrer: referrer.username });
    }
    return json({ error: 'Erreur serveur.' }, 500);
  }

  return json({
    ok: true,
    referrer: referrer.username,
    status: 'pending',
    flagged,
    rules: {
      minWager: FRAUD_CONFIG.minWager,
      minWagerFormatted: formatFcfa(FRAUD_CONFIG.minWager),
      bonus: FRAUD_CONFIG.bonusAmount,
      bonusFormatted: formatFcfa(FRAUD_CONFIG.bonusAmount),
      payoutDelayHours: Math.round(FRAUD_CONFIG.payoutDelayMs / 3.6e6),
    },
    message: flagged
      ? `Code appliqué. ${referrer.username} est votre parrain — validation en cours de vérification.`
      : `Code appliqué. ${referrer.username} est désormais votre parrain. Misez ${formatFcfa(
          FRAUD_CONFIG.minWager
        )} pour débloquer sa récompense.`,
  });
}

/* ----------------------------------------------------------------------- GET */
// Stats de l'ambassadeur authentifié : clics / inscriptions / actifs / gains
// + règles du programme + comptage des lignes signalées / verrouillées.
export async function GET(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service de parrainage indisponible.' }, 503);

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const { data: me, error: meErr } = await admin
    .from('profiles')
    .select('id, username, referral_code, is_ambassador')
    .eq('id', user.id)
    .maybeSingle();
  if (meErr) return json({ error: 'Erreur serveur.' }, 500);
  if (!me) return json({ error: 'Profil introuvable.' }, 404);

  // Inscriptions = filleuls liés à ce parrain. select('*') tolère l'absence des
  // colonnes anti-fraude (DB pré-migration 0003).
  const { data: rows, error: rowsErr } = await admin
    .from('referrals')
    .select('*')
    .eq('referrer_id', user.id);
  if (rowsErr) return json({ error: 'Erreur serveur.' }, 500);

  const referrals = rows || [];
  const signups = referrals.length;
  const active = referrals.filter((r) => r.status === 'qualified' || r.status === 'paid').length;
  const pending = referrals.filter((r) => r.status === 'pending').length;
  const flaggedCount = referrals.filter((r) => r.flagged).length;
  // « Verrouillé » = qualifié mais encore dans la fenêtre de paiement différé.
  const locked = referrals.filter(
    (r) => r.status === 'qualified' && !isPayoutWindowElapsed(r.reward_unlock_at)
  ).length;
  // Gains = récompenses réellement payées. On n'additionne jamais un montant non
  // débloqué (intégrité argent réel).
  const earnings = referrals
    .filter((r) => r.status === 'paid')
    .reduce((sum, r) => sum + (Number(r.reward_amount) || 0), 0);

  // Suivi des clics pas encore branché (voir /r/[code]) — 0 honnête.
  const clicks = 0;

  const base = (process.env.NEXT_PUBLIC_SITE_URL || '').replace(/\/$/, '');
  const referralLink = me.referral_code ? `${base}/r/${me.referral_code}` : null;

  return json({
    ok: true,
    ambassador: {
      userId: me.id,
      username: me.username,
      isAmbassador: !!me.is_ambassador,
      referralCode: me.referral_code,
      referralLink,
    },
    stats: {
      clicks,
      clicksTracked: false,
      signups,
      active,
      pending,
      flagged: flaggedCount,
      locked,
      earnings,
      earningsFormatted: formatFcfa(earnings),
    },
    // Règles publiques du programme — sûres à afficher côté client.
    rules: {
      minWager: FRAUD_CONFIG.minWager,
      minWagerFormatted: formatFcfa(FRAUD_CONFIG.minWager),
      bonus: FRAUD_CONFIG.bonusAmount,
      bonusFormatted: formatFcfa(FRAUD_CONFIG.bonusAmount),
      payoutDelayHours: Math.round(FRAUD_CONFIG.payoutDelayMs / 3.6e6),
      wagerRequired: wagerProgress(0).required,
    },
  });
}
