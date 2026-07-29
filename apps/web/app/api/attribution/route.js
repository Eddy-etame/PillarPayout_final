// /api/attribution — FIRST-TOUCH acquisition stamp.
//
//   POST (Bearer <supabase access token>)
//     { source?, medium?, campaign? }                    ← libellés grossiers
//     + utm_content?, utm_term?, click_id?, click_id_type?,
//       ref_code?, landing_path?, referrer_host?, first_seen_at?
//
// Writes, in one call, the two halves of the first touch:
//   • profiles.acq_source / acq_medium / acq_campaign / acq_at  (0007) — the
//     coarse labels /admin divides real spend by;
//   • user_attribution                                          (0008) — the
//     FULL first touch: utm_content / utm_term, the paid CLICK ID and its
//     network, the landing path, the referrer host and the ?ref= ambassador
//     code. Without a click id an ad platform's own reporting can never be
//     reconciled with ours, and an ambassador link that was never formally
//     applied used to leave no trace at all.
//
// SERVER-AUTHORITATIVE, by construction:
//   • the player is taken from the access token, NEVER from the body — a client
//     cannot attribute someone else's account;
//   • the body carries LABELS ONLY (no ids, no amounts, no money); each one is
//     slug-normalised / length-capped / control-char-stripped before it touches
//     the DB;
//   • profiles: the write is `.is('acq_at', null)` — first touch wins, forever.
//     user_attribution: user_id is the PRIMARY KEY and the insert ignores
//     duplicates, so first touch is enforced by the SCHEMA. A second POST
//     (different link, re-install, an attacker replaying a rival's campaign)
//     changes nothing;
//   • both targets are service_role-only (0005 revoked UPDATE on profiles from
//     `authenticated`; 0007/0008 never re-granted the acquisition columns, and
//     user_attribution has RLS with no policy), so this route is the only door.
// No balance, bonus or referral state is touched here — attribution is a label,
// never money. Real referral credit stays behind /api/referral + qualify_referral.
import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase/admin';
import { slug } from '@/lib/acquisition';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const json = (body, status = 200) => NextResponse.json(body, { status });

const MAX_LEN = 200;
const CLICK_ID_TYPES = new Set(['gclid', 'fbclid', 'ttclid', 'msclkid', 'twclid', 'li_fat_id', 'igshid']);

// Borne + nettoie toute valeur venue du client. Le client nettoie déjà ; on
// refait le travail ici parce qu'un corps de requête est toujours hostile.
function str(value, max = MAX_LEN) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object') return null;
  let out = '';
  for (const ch of String(value)) {
    const code = ch.codePointAt(0);
    if (code >= 32 && code !== 127) out += ch; // aucun caractère de contrôle
  }
  out = out.trim();
  return out ? out.slice(0, max) : null;
}

// Date ISO plausible (ni futur lointain, ni antiquité) sinon null.
function isoDate(value) {
  const s = str(value, 40);
  if (!s) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  const now = Date.now();
  if (t > now + 6 * 3600e3 || t < now - 2 * 365 * 864e5) return null;
  return new Date(t).toISOString();
}

// Un HÔTE, pas une URL : une URL de référent complète transporte une query
// (parfois des jetons) et n'apporte rien de plus au reporting.
function host(value) {
  const s = str(value, 120);
  if (!s) return null;
  const h = s.toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split('?')[0];
  return /^[a-z0-9.-]+$/.test(h) ? h : null;
}

// Chemin d'atterrissage : commence par '/', sans query ni fragment.
function path(value) {
  const s = str(value, 160);
  if (!s) return null;
  const p = s.split('?')[0].split('#')[0];
  return p.startsWith('/') ? p : `/${p}`;
}

async function getUser(request, admin) {
  const header = request.headers.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error) return null;
  return data?.user || null;
}

// La base n'a pas encore reçu 0007/0008 : l'attribution est de l'instrumentation,
// elle ne doit jamais faire échouer une inscription.
const isMissingSchema = (err) =>
  err?.code === '42P01' || err?.code === '42703' || /(relation|column) .* does not exist/i.test(err?.message || '');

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

  // --- les trois libellés grossiers (profiles.acq_*) -------------------------
  // `utm_*` est accepté comme alias : le client (lib/attribution) envoie les deux.
  const source = slug(body?.source ?? body?.utm_source);
  const medium = slug(body?.medium ?? body?.utm_medium);
  const campaign = slug(body?.campaign ?? body?.utm_campaign);

  // --- le premier contact complet (user_attribution) -------------------------
  const clickType = str(body?.click_id_type, 20);
  const refCode = (str(body?.ref_code, 64) || '').toLowerCase() || null;
  const attribution = {
    user_id: user.id, // ← du JETON, jamais du corps de la requête
    utm_source: source || null,
    utm_medium: medium || null,
    utm_campaign: campaign || null,
    utm_content: slug(body?.utm_content) || null,
    utm_term: slug(body?.utm_term) || null,
    click_id: str(body?.click_id, 120),
    click_id_type: clickType && CLICK_ID_TYPES.has(clickType) ? clickType : null,
    landing_path: path(body?.landing_path),
    referrer_host: host(body?.referrer_host),
    ref_code: refCode,
    first_seen_at: isoDate(body?.first_seen_at),
  };

  // Rien d'exploitable → on ne pose SURTOUT pas de verrou. Sinon le vrai premier
  // contact (qui peut arriver quelques millisecondes plus tard) serait exclu.
  const hasSignal =
    Boolean(source || medium || campaign) ||
    Boolean(attribution.click_id) ||
    Boolean(attribution.ref_code);
  if (!hasSignal) return json({ ok: true, skipped: 'empty' });

  // ---------------------------------------------------------------- 1) ligne
  // FIRST TOUCH par le SCHÉMA : user_id est la clé primaire et les doublons sont
  // ignorés. Aucune campagne ultérieure ne peut voler l'attribution.
  let attributionWritten = false;
  const { error: attrErr } = await admin
    .from('user_attribution')
    .upsert(attribution, { onConflict: 'user_id', ignoreDuplicates: true });
  if (!attrErr) attributionWritten = true;
  else if (!isMissingSchema(attrErr)) {
    // On journalise implicitement par le code de retour, mais on ne casse jamais
    // le tunnel : le tampon acq_* ci-dessous doit quand même avoir sa chance.
    attributionWritten = false;
  }

  // ------------------------------------------------------------- 2) tampon
  if (!source && !medium && !campaign) {
    return json({ ok: true, attribution: attributionWritten, stamped: false });
  }

  // Lecture du verrou d'abord : un appelant répété obtient une réponse honnête
  // et bon marché.
  const { data: me, error: meErr } = await admin
    .from('profiles')
    .select('id, acq_at, acq_source, acq_campaign')
    .eq('id', user.id)
    .maybeSingle();
  if (meErr) return json({ error: 'Erreur serveur.' }, 500);
  if (!me) return json({ error: 'Profil introuvable.' }, 404);
  if (me.acq_at) {
    return json({
      ok: true,
      alreadyAttributed: true,
      attribution: attributionWritten,
      source: me.acq_source,
      campaign: me.acq_campaign,
    });
  }

  // First touch wins : le garde `.is('acq_at', null)` transforme un double POST
  // concurrent en no-op au lieu d'écraser le tampon antérieur.
  const { error: upErr } = await admin
    .from('profiles')
    .update({
      acq_source: source || null,
      acq_medium: medium || null,
      acq_campaign: campaign || null,
      acq_at: new Date().toISOString(),
    })
    .eq('id', user.id)
    .is('acq_at', null);

  if (upErr) {
    if (isMissingSchema(upErr)) return json({ ok: true, skipped: 'not_migrated' });
    return json({ error: 'Erreur serveur.' }, 500);
  }

  return json({
    ok: true,
    attribution: attributionWritten,
    stamped: true,
    source: source || null,
    medium: medium || null,
    campaign: campaign || null,
  });
}

/* ---------------------------------------------------------------------- GET */
// L'attribution enregistrée du joueur authentifié (lecture seule) — utile au
// débogage et à l'écran ambassadeur. Rien de sensible : ce sont ses propres
// libellés d'acquisition.
export async function GET(request) {
  const admin = getSupabaseAdmin();
  if (!admin) return json({ error: 'Service indisponible.' }, 503);

  const user = await getUser(request, admin);
  if (!user) return json({ error: 'Connexion requise.' }, 401);

  const { data, error } = await admin
    .from('user_attribution')
    .select('*')
    .eq('user_id', user.id)
    .maybeSingle();

  if (error) return json({ ok: true, attribution: null });
  return json({ ok: true, attribution: data || null });
}
