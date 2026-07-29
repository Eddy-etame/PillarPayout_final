// /r/<code> — le lien de parrainage. C'est le HAUT DU TUNNEL.
//
// Chaque tap sur un lien partagé (WhatsApp, statut, affiche, pub) passe ici.
// La route fait trois choses, puis redirige vers l'accueil :
//   1. Résout le code → le parrain (côté serveur, jamais depuis le client).
//   2. Enregistre UNE visite dans `referral_clicks` (migration 0009), avec des
//      empreintes IP/UA hachées et poivrées — jamais d'IP ni d'UA en clair.
//   3. Dépose deux cookies : `pp_ref` (le code, lisible par /auth) et `pp_rc`
//      (l'id du clic, httpOnly) pour que l'inscription qui suivra puisse être
//      RATTACHÉE au clic qui l'a produite.
//
// Honnêteté du compteur : un clic n'est compté qu'une fois par (code, IP, UA)
// sur une fenêtre de 6 h, et les robots d'aperçu de lien (WhatsApp, Facebook,
// Telegram…) ne sont JAMAIS comptés. Un ambassadeur ne peut pas gonfler son
// chiffre en rafraîchissant, et une prévisualisation de lien n'invente pas
// d'audience. Aucun argent n'est touché ici.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { captureSignals } from '@/lib/fraud';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Fenêtre de dé-duplication d'un clic (même code, même empreinte).
const DEDUPE_MS = 6 * 60 * 60 * 1000;
// Durée d'attribution : un clic « appartient » à son parrain pendant 30 jours.
const COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

// Robots d'aperçu de lien et crawlers : ils suivent l'URL dès l'envoi du message,
// avant même qu'un humain l'ait vu. Les compter serait mentir.
const BOT_UA = [
  'whatsapp', 'facebookexternalhit', 'facebookcatalog', 'telegrambot', 'twitterbot',
  'discordbot', 'slackbot', 'linkedinbot', 'pinterest', 'redditbot', 'skypeuripreview',
  'vkshare', 'embedly', 'quora link preview', 'applebot', 'googlebot', 'bingbot',
  'yandex', 'duckduckbot', 'baiduspider', 'ahrefsbot', 'semrushbot', 'petalbot',
  'bot', 'crawler', 'spider', 'preview', 'headlesschrome', 'lighthouse',
];
const isBot = (ua) => {
  const s = (ua || '').toLowerCase();
  return !s || BOT_UA.some((b) => s.includes(b));
};

// Étiquettes de campagne : libellés d'affichage, jamais de la logique. On les
// réduit à un slug court et inoffensif avant de les écrire.
const slug = (v) =>
  String(v || '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32) || null;

export async function GET(request, { params }) {
  const raw = String(params?.code || '').trim().toLowerCase();
  const code = /^[a-z0-9]{3,32}$/.test(raw) ? raw : '';

  const url = new URL(request.url);
  const campaign = slug(url.searchParams.get('c') || url.searchParams.get('utm_campaign'));
  const source = slug(url.searchParams.get('s') || url.searchParams.get('utm_source'));

  // Destination : l'accueil, avec ?ref= pour les navigations directes vers /auth.
  const dest = new URL('/', url.origin);
  if (code) dest.searchParams.set('ref', code);
  // On reporte les paramètres d'attribution sur la destination : sans ça, un
  // lien ambassadeur poussé par une pub (…/r/abc?utm_campaign=lancement) perdait
  // sa campagne à la redirection, et lib/attribution ne voyait plus que le code.
  for (const key of [
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
    'src', 'md', 'camp',
    'gclid', 'fbclid', 'ttclid', 'msclkid', 'twclid', 'li_fat_id', 'igshid',
  ]) {
    const value = url.searchParams.get(key);
    if (value) dest.searchParams.set(key, value.slice(0, 200));
  }
  // Les formes ultra-courtes propres à ce lien (?c= campagne, ?s= source) sont
  // normalisées vers le vocabulaire utm_* que lib/attribution comprend.
  if (campaign && !dest.searchParams.has('utm_campaign')) dest.searchParams.set('utm_campaign', campaign);
  if (source && !dest.searchParams.has('utm_source')) dest.searchParams.set('utm_source', source);
  const res = NextResponse.redirect(dest, 302);

  if (!code) return res; // lien malformé → accueil, rien d'enregistré

  // Le cookie du code est LISIBLE côté client : /auth le relit pour pré-remplir
  // le parrainage quand l'utilisateur arrive sur l'inscription par un autre
  // chemin que ?ref=. Ce n'est pas un secret — c'est un code public.
  res.cookies.set('pp_ref', code, {
    path: '/',
    maxAge: COOKIE_MAX_AGE,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
  });

  const admin = getSupabaseAdmin();
  if (!admin) return res; // pas de service role → on redirige quand même

  try {
    const ua = request.headers.get('user-agent') || '';
    const signals = captureSignals(request, {});

    // Le parrain (peut être introuvable : faute de frappe, code supprimé).
    const { data: referrer } = await admin
      .from('profiles')
      .select('id')
      .eq('referral_code', code)
      .maybeSingle();

    if (isBot(ua)) return res; // aperçu de lien : on ne compte pas, on redirige

    // Dé-duplication : même code + même empreinte dans les 6 dernières heures.
    const since = new Date(Date.now() - DEDUPE_MS).toISOString();
    let clickId = null;
    if (signals.ipHash && signals.uaHash) {
      const { data: recent } = await admin
        .from('referral_clicks')
        .select('id')
        .eq('code', code)
        .eq('ip_hash', signals.ipHash)
        .eq('ua_hash', signals.uaHash)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(1);
      if (recent?.length) clickId = recent[0].id;
    }

    if (!clickId) {
      const { data: ins } = await admin
        .from('referral_clicks')
        .insert({
          code,
          referrer_id: referrer?.id || null,
          campaign,
          source,
          ip_hash: signals.ipHash,
          subnet_hash: signals.subnetHash,
          ua_hash: signals.uaHash,
        })
        .select('id')
        .maybeSingle();
      clickId = ins?.id || null;
    }

    // L'id du clic voyage en httpOnly : /api/referral le relit côté serveur pour
    // marquer la conversion. Le client ne peut ni le lire ni le fabriquer.
    if (clickId) {
      res.cookies.set('pp_rc', String(clickId), {
        path: '/',
        maxAge: COOKIE_MAX_AGE,
        httpOnly: true,
        sameSite: 'lax',
        secure: process.env.NODE_ENV === 'production',
      });
    }
  } catch {
    /* la mesure ne doit JAMAIS casser l'arrivée d'un joueur */
  }

  return res;
}
