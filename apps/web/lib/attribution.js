'use client';
// ============================================================================
// lib/attribution.js — FIRST-TOUCH attribution capture (client side).
//
// Le plan de démarrage de PillarPayout, c'est des ambassadeurs PAYÉS, des amis
// et de la PUB, financés sur un flotteur de 100 000 FCFA. Sans ce module, aucun
// joueur n'est rattachable à une campagne ni à un ambassadeur — donc chaque
// franc dépensé est invérifiable.
//
// Ce que fait ce fichier, et seulement ça :
//   • à la PREMIÈRE visite, lit ?utm_* / ?gclid|fbclid|ttclid / ?ref= dans l'URL,
//     plus le chemin d'atterrissage et l'hôte du référent ;
//   • persiste en PREMIER CONTACT (first-touch) dans localStorage ET dans un
//     cookie — le cookie survit là où localStorage est purgé (mode privé,
//     WebView Android, nettoyeurs de stockage très courants sur mobile bas de
//     gamme), et l'inscription arrive souvent des jours après le clic ;
//   • n'ÉCRASE JAMAIS un premier contact attribué. Le dernier contact ferait
//     perdre à l'ambassadeur le joueur qu'il a réellement amené.
//
// Ce que ce fichier NE fait PAS : écrire en base. L'attribution est enregistrée
// côté SERVEUR à l'inscription (/api/attribution, client admin), à partir de la
// session Supabase — le navigateur ne choisit jamais l'identité qu'il attribue.
//
// API publique :
//   captureAttribution()  -> object|null   capture (idempotent) + persiste
//   getAttribution()      -> object|null   le premier contact mémorisé
//   sendAttribution()     -> Promise       envoie au serveur (session requise)
//   clearAttribution()    -> void
//
// SSR-safe (no-op sans window) et ne lève jamais d'exception.
// ============================================================================
import { track } from '@/lib/analytics';
import { slug } from '@/lib/acquisition';
import { getSupabase } from '@/lib/supabase/client';

const STORAGE_KEY = 'pp_attr';
const COOKIE_KEY = 'pp_attr';
const COOKIE_DAYS = 90; // la fenêtre de considération réelle sur ce marché
const MAX_LEN = 200; // garde-fou : aucune valeur d'URL n'a de raison d'être longue

// Les identifiants de clic payant, par réseau. L'ordre fixe la priorité quand
// plusieurs sont présents (rare, mais possible avec des redirections).
const CLICK_IDS = ['gclid', 'fbclid', 'ttclid', 'msclkid', 'twclid', 'li_fat_id', 'igshid'];

const isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';

// Nettoie une valeur venue de l'URL : trim, longueur bornée, pas de caractères
// de contrôle. On ne « valide » pas plus — le serveur re-nettoie de toute façon.
function clean(value) {
  if (value === null || value === undefined) return null;
  let s = '';
  for (const ch of String(value)) {
    const code = ch.codePointAt(0);
    if (code >= 32 && code !== 127) s += ch; // aucun caractère de contrôle ne passe
  }
  s = s.trim();
  return s ? s.slice(0, MAX_LEN) : null;
}

/* ------------------------------------------------------------------ cookie */
function readCookie(name) {
  try {
    const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : null;
  } catch {
    return null;
  }
}

function writeCookie(name, value, days) {
  try {
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    const secure = window.location.protocol === 'https:' ? '; Secure' : '';
    document.cookie = `${name}=${encodeURIComponent(value)}; expires=${expires}; path=/; SameSite=Lax${secure}`;
  } catch {
    /* cookies désactivés — localStorage prend le relais */
  }
}

/* ------------------------------------------------------------------- store */
function readStored() {
  if (!isBrowser()) return null;
  let raw = null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {}
  if (!raw) raw = readCookie(COOKIE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeStored(record) {
  const raw = JSON.stringify(record);
  try {
    localStorage.setItem(STORAGE_KEY, raw);
  } catch {}
  // Le cookie est la copie de secours : localStorage est le premier stockage
  // effacé par les nettoyeurs préinstallés sur les Android d'entrée de gamme.
  writeCookie(COOKIE_KEY, raw, COOKIE_DAYS);
}

/** Un enregistrement porte-t-il un vrai signal d'acquisition ? */
function isAttributed(record) {
  if (!record) return false;
  return Boolean(
    record.utm_source || record.utm_campaign || record.utm_medium || record.click_id || record.ref_code
  );
}

/* ------------------------------------------------------------------ lecture */
function readFromUrl() {
  const params = new URLSearchParams(window.location.search || '');

  const record = {
    utm_source: null,
    utm_medium: null,
    utm_campaign: null,
    utm_content: null,
    utm_term: null,
    click_id: null,
    click_id_type: null,
    ref_code: null,
    landing_path: null,
    referrer_host: null,
    first_seen_at: new Date().toISOString(),
  };

  // utm_* + les alias courts qu'un lien WhatsApp ou une affiche porte vraiment
  // (?src / ?md / ?camp — même vocabulaire que lib/acquisition et /r/<code>).
  // Les valeurs sont SLUGIFIÉES : c'est ce qui fait qu'une campagne saisie dans
  // le formulaire de dépense admin et un ?utm_campaign= venu d'un lien tombent
  // sur la même clé de regroupement (campaign_spend.campaign ↔ campaign_key).
  record.utm_source = slug(clean(params.get('utm_source') || params.get('src'))) || null;
  record.utm_medium = slug(clean(params.get('utm_medium') || params.get('md'))) || null;
  record.utm_campaign = slug(clean(params.get('utm_campaign') || params.get('camp') || params.get('c'))) || null;
  record.utm_content = slug(clean(params.get('utm_content'))) || null;
  record.utm_term = slug(clean(params.get('utm_term'))) || null;

  for (const key of CLICK_IDS) {
    const value = clean(params.get(key));
    if (value) {
      record.click_id = value;
      record.click_id_type = key;
      break;
    }
  }

  // ?ref= (lien ambassadeur) — même clé que l'écran d'inscription. On accepte
  // aussi /r/<code>, la forme courte des liens de parrainage.
  const shortLink = (window.location.pathname || '').match(/^\/r\/([^/?#]+)/i);
  const ref = clean(params.get('ref') || (shortLink ? shortLink[1] : null));
  if (ref) record.ref_code = ref.toLowerCase();

  // Chemin d'atterrissage SANS la query : les paramètres sont déjà découpés
  // ci-dessus et une URL complète stockerait du bruit (et parfois des jetons).
  record.landing_path = clean(window.location.pathname) || '/';

  // On ne garde que l'HÔTE du référent, jamais l'URL complète (fuite de query).
  try {
    const ref0 = document.referrer || '';
    if (ref0) {
      const host = new URL(ref0).hostname;
      if (host && host !== window.location.hostname) record.referrer_host = clean(host);
    }
  } catch {}

  return record;
}

/* ------------------------------------------------------------------- API */

/**
 * Capture (idempotente) le premier contact et le persiste.
 *
 * Règle : un premier contact ATTRIBUÉ est immuable — on ne le remplace jamais
 * par une visite ultérieure. Seul cas d'écriture après coup : le premier contact
 * était « direct » (aucun signal) et une visite suivante en apporte un ; on
 * enrichit alors l'enregistrement en CONSERVANT la date de première visite.
 * Sans cette exception, un joueur qui découvre le site en direct puis revient
 * par le lien d'un ambassadeur ne créditerait jamais cet ambassadeur.
 *
 * @returns {object|null} l'enregistrement de premier contact
 */
export function captureAttribution() {
  if (!isBrowser()) return null;
  try {
    const stored = readStored();
    if (isAttributed(stored)) return stored; // immuable — on s'arrête là

    const fresh = readFromUrl();

    if (!isAttributed(fresh)) {
      // Rien à attribuer. On mémorise quand même la toute première visite pour
      // dater la fenêtre de considération, sans écraser une visite antérieure.
      if (stored) return stored;
      writeStored(fresh);
      return fresh;
    }

    const record = {
      ...fresh,
      first_seen_at: stored?.first_seen_at || fresh.first_seen_at,
      // le chemin d'atterrissage retenu est celui de la visite ATTRIBUÉE
    };
    writeStored(record);
    return record;
  } catch {
    return null;
  }
}

/** Le premier contact mémorisé (localStorage puis cookie). */
export function getAttribution() {
  if (!isBrowser()) return null;
  return readStored();
}

/** Oublie l'attribution mémorisée (après enregistrement serveur réussi). */
export function clearAttribution() {
  if (!isBrowser()) return;
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {}
  writeCookie(COOKIE_KEY, '', -1);
}

async function accessToken() {
  try {
    const sb = getSupabase();
    if (!sb) return null;
    const { data } = await sb.auth.getSession();
    return data?.session?.access_token || null;
  } catch {
    return null;
  }
}

/**
 * Envoie le premier contact au serveur pour qu'il soit écrit sur le profil.
 * Nécessite une session (le serveur déduit l'identité du jeton, jamais du corps
 * de la requête). Le serveur est idempotent : first-touch gagne toujours, un
 * second appel ne peut pas réécrire l'attribution.
 *
 * Fire-and-forget : ne bloque jamais l'inscription et ne lève jamais.
 */
export async function sendAttribution() {
  if (!isBrowser()) return { ok: false, error: 'no_window' };
  const record = getAttribution() || captureAttribution();
  if (!record) return { ok: false, error: 'nothing_to_send' };
  try {
    const token = await accessToken();
    if (!token) return { ok: false, error: 'no_session' }; // un appel ultérieur réessaiera
    const res = await fetch('/api/attribution', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      // `source / medium / campaign` sont les trois libellés grossiers attendus
      // par le tampon profiles.acq_* (0007_acquisition) ; le reste alimente
      // user_attribution (0008). Un seul appel écrit les deux.
      body: JSON.stringify({
        ...record,
        source: record.utm_source || null,
        medium: record.utm_medium || null,
        campaign: record.utm_campaign || null,
      }),
      keepalive: true,
    });
    return await res.json().catch(() => ({ ok: res.ok }));
  } catch {
    return { ok: false, error: 'network' };
  }
}

/**
 * À appeler une fois au montage de l'app : capture + événement analytics.
 * `visit_attributed` n'est émis que pour une visite réellement attribuée (sinon
 * chaque visite directe polluerait l'entonnoir).
 */
export function initAttribution() {
  const record = captureAttribution();
  if (record && isAttributed(record)) {
    track('visit_attributed', {
      utm_source: record.utm_source || null,
      utm_medium: record.utm_medium || null,
      utm_campaign: record.utm_campaign || null,
      click_id_type: record.click_id_type || null,
      ref_code: record.ref_code || null,
      landing_path: record.landing_path || null,
      referrer_host: record.referrer_host || null,
    });
  }
  return record;
}

export default { captureAttribution, getAttribution, clearAttribution, sendAttribution, initAttribution };
