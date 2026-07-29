// /api/referral — parrainage / système ambassadeur.
//
//   POST → applique un code de parrainage sur le compte du nouveau joueur :
//          renseigne profiles.referred_by et crée une ligne `referrals` (status 'pending').
//          Fait tourner les garde-fous anti-abus (lib/fraud) : auto-parrainage,
//          multi-comptes même appareil / même IP, capture d'empreinte device+IP.
//   GET  → renvoie le TABLEAU DE BORD de l'ambassadeur : le tunnel complet
//          (clics attribués → inscriptions → joueurs ayant misé → total misé)
//          et les gains en trois états (EN ATTENTE / QUALIFIÉ / VERSÉ), plus le
//          détail par filleul et les règles du programme (mise minimale, bonus,
//          délai de paiement). Tout est calculé côté serveur.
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

// Le clic qui a produit cette inscription. L'id vient du cookie httpOnly `pp_rc`
// posé par /r/<code> — le client ne peut ni le lire ni le fabriquer. On ne
// l'accepte QUE si le code du clic est bien celui qu'on applique : la campagne
// est donc toujours celle du serveur, jamais une étiquette envoyée par le client.
async function resolveClick(admin, request, code) {
  const raw = request?.cookies?.get?.('pp_rc')?.value;
  const id = Number(raw);
  if (!Number.isFinite(id) || id <= 0) return null;
  try {
    const { data } = await admin
      .from('referral_clicks')
      .select('id, code, campaign, source, converted_user_id')
      .eq('id', id)
      .maybeSingle();
    if (!data || String(data.code).toLowerCase() !== code) return null;
    return data;
  } catch {
    return null; // table absente (pré-migration 0009) → attribution silencieuse
  }
}

/* ---------------------------------------------------------------------- POST */
// Body: { code?, fingerprint? }. L'utilisateur authentifié = le nouveau filleul.
// À défaut de `code` dans le corps, on retombe sur le cookie `pp_ref` déposé par
// /r/<code> — c'est ce qui permet à un joueur venu d'un lien WhatsApp de rester
// attribué à son parrain même s'il s'inscrit trois écrans plus loin.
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

  const cookieCode = request?.cookies?.get?.('pp_ref')?.value || '';
  const code = String(body?.code || cookieCode || '').trim().toLowerCase();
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
  // Attribution : le clic (donc la campagne) qui a produit cette inscription.
  const click = await resolveClick(admin, request, code);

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
      campaign: click?.campaign || null,
      source: click?.source || null,
    }
  );
  if (insErr) {
    // unique(referred_id) → le filleul est déjà enregistré (course concurrente).
    if (insErr.code === '23505') {
      return json({ ok: true, alreadyApplied: true, referrer: referrer.username });
    }
    return json({ error: 'Erreur serveur.' }, 500);
  }

  // Boucler le tunnel : ce clic a produit ce compte. `.is('converted_user_id',
  // null)` rend l'écriture idempotente — un clic ne compte jamais deux
  // conversions. Best effort : la mesure ne casse jamais le parcours.
  if (click?.id && !click.converted_user_id) {
    await admin
      .from('referral_clicks')
      .update({ converted_user_id: user.id, converted_at: new Date().toISOString() })
      .eq('id', click.id)
      .is('converted_user_id', null)
      .then(
        () => {},
        () => {}
      );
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
// LE TABLEAU DE BORD AMBASSADEUR — tout est calculé ICI, côté serveur, avec la
// clé service_role, à partir de l'identité prouvée par le jeton Bearer. Le
// client n'envoie AUCUN identifiant et AUCUN montant : il ne fait qu'afficher.
//
// Le tunnel complet, dans l'ordre où l'argent le parcourt :
//   clics  → inscriptions → joueurs (>= 1 mise réelle) → total misé → gains
// et les gains eux-mêmes en trois états : EN ATTENTE / QUALIFIÉ / VERSÉ.
//
// Règle d'honnêteté absolue : un zéro reste un zéro. Rien n'est estimé, extrapolé
// ni arrondi vers le haut. Le seul chiffre PROJETÉ (`pendingPotential`) est
// explicitement séparé des gains réels et n'entre dans aucun total.

// Somme des mises réelles par filleul. Découpé en lots : `in()` sur une liste
// non bornée finit par dépasser la longueur d'URL de PostgREST.
async function wageredByUsers(admin, ids) {
  const totals = new Map();
  if (!ids.length) return totals;
  const CHUNK = 100;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const { data, error } = await admin
      .from('bets')
      .select('user_id, amount')
      .in('user_id', slice)
      .limit(20000);
    if (error) continue;
    for (const b of data || []) {
      const amt = Number(b.amount) || 0;
      if (amt <= 0) continue;
      totals.set(b.user_id, (totals.get(b.user_id) || 0) + amt);
    }
  }
  return totals;
}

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

  // --- Inscriptions attribuées (select('*') tolère une base pré-migration) ---
  const { data: rows, error: rowsErr } = await admin
    .from('referrals')
    .select('*')
    .eq('referrer_id', user.id)
    .order('created_at', { ascending: false });
  if (rowsErr) return json({ error: 'Erreur serveur.' }, 500);
  const referrals = rows || [];

  // --- Clics attribués (migration 0009). Absente → clicksTracked:false, 0 honnête ---
  let clicks = 0;
  let clicksConverted = 0;
  let clicksTracked = true;
  let campaigns = [];
  try {
    const { data: clickRows, count, error } = await admin
      .from('referral_clicks')
      .select('campaign, source, converted_user_id', { count: 'exact' })
      .eq('referrer_id', user.id)
      .order('created_at', { ascending: false })
      .limit(2000);
    if (error) throw error;
    clicks = count ?? (clickRows || []).length;
    const byCampaign = new Map();
    for (const c of clickRows || []) {
      if (c.converted_user_id) clicksConverted += 1;
      const key = c.campaign || c.source || null;
      if (!key) continue;
      const cur = byCampaign.get(key) || { name: key, clicks: 0, signups: 0 };
      cur.clicks += 1;
      if (c.converted_user_id) cur.signups += 1;
      byCampaign.set(key, cur);
    }
    campaigns = [...byCampaign.values()].sort((a, b) => b.clicks - a.clicks).slice(0, 8);
  } catch {
    clicksTracked = false;
  }

  // --- Mises réelles de chaque filleul → « devenu joueur » + total misé ---
  const ids = [...new Set(referrals.map((r) => r.referred_id).filter(Boolean))];
  const wagers = await wageredByUsers(admin, ids);

  // Pseudos des filleuls (le parrain les voit déjà dans son profil).
  const names = new Map();
  if (ids.length) {
    const { data: profs } = await admin.from('profiles').select('id, username').in('id', ids.slice(0, 500));
    for (const p of profs || []) names.set(p.id, p.username);
  }

  // --- Le tunnel ---
  const signups = referrals.length;
  const players = ids.filter((id) => (wagers.get(id) || 0) > 0).length;
  const totalWagered = [...wagers.values()].reduce((s, v) => s + v, 0);

  // --- Les gains, en trois états. Un seul est de l'argent déjà à vous. ---
  const pendingRows = referrals.filter((r) => r.status === 'pending');
  const qualifiedRows = referrals.filter((r) => r.status === 'qualified');
  const paidRows = referrals.filter((r) => r.status === 'paid');

  const sumReward = (list) => list.reduce((s, r) => s + (Number(r.reward_amount) || 0), 0);
  const qualifiedAmount = sumReward(qualifiedRows);
  const paidAmount = sumReward(paidRows);

  // Qualifié = acquis, mais le délai anti-fraude court encore pour une partie.
  const payableNow = qualifiedRows.filter((r) => isPayoutWindowElapsed(r.reward_unlock_at));
  const lockedRows = qualifiedRows.filter((r) => !isPayoutWindowElapsed(r.reward_unlock_at));
  const nextUnlockAt =
    lockedRows
      .map((r) => r.reward_unlock_at)
      .filter(Boolean)
      .sort()[0] || null;

  // PROJECTION, pas un gain : ce que les filleuls encore en attente RAPPORTERAIENT
  // s'ils atteignaient tous la mise minimale. Jamais additionné aux gains réels.
  const pendingPotential = pendingRows.filter((r) => !r.flagged).length * FRAUD_CONFIG.bonusAmount;

  // --- Détail par filleul : où il en est, et donc où en est votre récompense ---
  const filleuls = referrals.slice(0, 100).map((r) => {
    const wagered = wagers.get(r.referred_id) || 0;
    const required = Number(r.min_wager_required) || FRAUD_CONFIG.minWager;
    const progress = wagerProgress(wagered);
    return {
      id: r.id,
      name: names.get(r.referred_id) || `Joueur ${String(r.referred_id || '').slice(0, 6)}`,
      status: r.status || 'pending',
      // On expose le fait qu'une ligne est en vérification, jamais le motif :
      // donner le motif, c'est donner la carte des garde-fous à un fraudeur.
      underReview: !!r.flagged,
      joinedAt: r.created_at || null,
      wagered,
      required,
      remaining: Math.max(0, required - wagered),
      ratio: required > 0 ? Math.min(1, wagered / required) : 1,
      met: progress.met,
      reward: Number(r.reward_amount) || 0,
      qualifiedAt: r.qualified_at || null,
      unlockAt: r.reward_unlock_at || null,
      paidAt: r.paid_at || null,
      payable: r.status === 'qualified' && isPayoutWindowElapsed(r.reward_unlock_at),
    };
  });

  const base = (process.env.NEXT_PUBLIC_SITE_URL || '').replace(/\/$/, '');
  const referralLink = me.referral_code ? `${base}/r/${me.referral_code}` : null;

  return json({
    ok: true,
    ambassador: {
      userId: me.id,
      username: me.username,
      isAmbassador: !!me.is_ambassador,
      referralCode: me.referral_code,
      // Chemin relatif : le client le préfixe de son propre origine quand
      // NEXT_PUBLIC_SITE_URL n'est pas défini (dev, preview).
      referralPath: me.referral_code ? `/r/${me.referral_code}` : null,
      referralLink,
    },
    // Le tunnel, dans l'ordre.
    funnel: {
      clicks,
      clicksTracked,
      clicksConverted,
      signups,
      players,
      totalWagered,
      totalWageredFormatted: formatFcfa(totalWagered),
      // Taux honnêtes : null quand le dénominateur est zéro (on n'invente pas un 0 %).
      clickToSignup: clicks > 0 ? signups / clicks : null,
      signupToPlayer: signups > 0 ? players / signups : null,
    },
    earnings: {
      pendingCount: pendingRows.length,
      pendingPotential,
      pendingPotentialFormatted: formatFcfa(pendingPotential),
      qualifiedCount: qualifiedRows.length,
      qualifiedAmount,
      qualifiedAmountFormatted: formatFcfa(qualifiedAmount),
      payableNowCount: payableNow.length,
      lockedCount: lockedRows.length,
      nextUnlockAt,
      paidCount: paidRows.length,
      paidAmount,
      paidAmountFormatted: formatFcfa(paidAmount),
      underReviewCount: referrals.filter((r) => r.flagged).length,
    },
    campaigns,
    filleuls,
    // Règles publiques du programme — sûres à afficher côté client.
    rules: {
      minWager: FRAUD_CONFIG.minWager,
      minWagerFormatted: formatFcfa(FRAUD_CONFIG.minWager),
      bonus: FRAUD_CONFIG.bonusAmount,
      bonusFormatted: formatFcfa(FRAUD_CONFIG.bonusAmount),
      payoutDelayHours: Math.round(FRAUD_CONFIG.payoutDelayMs / 3.6e6),
      wagerRequired: wagerProgress(0).required,
    },
    // Rétro-compatibilité : l'ancienne forme `stats` reste servie tant qu'un
    // appelant existant s'en sert.
    stats: {
      clicks,
      clicksTracked,
      signups,
      active: qualifiedRows.length + paidRows.length,
      pending: pendingRows.length,
      flagged: referrals.filter((r) => r.flagged).length,
      locked: lockedRows.length,
      earnings: paidAmount,
      earningsFormatted: formatFcfa(paidAmount),
    },
  });
}
