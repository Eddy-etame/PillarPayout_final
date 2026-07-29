'use client';
// ============================================================================
// lib/share.js — LA BOUCLE DE PARTAGE.
//
// Le démarrage à froid de PillarPayout se joue sur WhatsApp, au Cameroun, sur
// des Android d'entrée de gamme. Le canal le moins cher du produit, c'est le
// pouce d'un joueur qui vient d'encaisser. Ce module est la seule source de
// vérité du partage : un seul texte, un seul format de lien, un seul chemin.
//
// Trois règles, non négociables :
//
//   1. LE LIEN EST TOUJOURS /r/<code>, jamais `?ref=`. Seule la route /r/<code>
//      compte le clic dans `referral_clicks` (migration 0009) et dépose le
//      cookie qui rattachera l'inscription à son parrain. Un `?ref=` partagé est
//      un clic invisible : l'ambassadeur travaille et personne ne le voit.
//      Sans code (invité, profil pas encore chargé) on partage le domaine nu —
//      on n'invente JAMAIS un code.
//
//   2. LE TEXTE NE PORTE PAS L'URL quand `navigator.share` la prend en charge.
//      Sur Android, la feuille native concatène `text` + `url` ; mettre le lien
//      dans les deux l'affiche deux fois dans le message WhatsApp. Le lien
//      n'est recollé au texte que pour les chemins qui n'ont pas de champ url
//      (wa.me, presse-papiers).
//
//   3. ON NE MENT PAS. Un gain démo est annoncé comme démo, en toutes lettres,
//      dans le message lui-même — pas seulement dans l'interface que le
//      destinataire ne verra jamais.
//
// API :
//   shareOrigin()                     -> string
//   referralUrl(code)                 -> string   (/r/<code> ou domaine nu)
//   buildWinShare({...})              -> payload
//   buildInviteShare({...})           -> payload
//   buildReceiptShare({...})          -> payload   (preuve de retrait)
//   shareOrCopy(payload)              -> Promise<'shared'|'copied'|'cancelled'|'failed'>
//   canNativeShare()                  -> boolean
//
// Un « payload » = { title, text, url, full, waHref } où `full` est le message
// complet lien inclus (presse-papiers) et `waHref` le lien wa.me prêt à ouvrir.
// ============================================================================
import { track } from '@/lib/analytics';

const FALLBACK_ORIGIN = 'https://pillarpayout.com';

const isBrowser = () => typeof window !== 'undefined';

/** L'origine réelle (localhost en dev, le domaine en prod). */
export function shareOrigin() {
  if (!isBrowser()) return FALLBACK_ORIGIN;
  return window.location.origin || FALLBACK_ORIGIN;
}

/**
 * Le lien à partager. Avec un code de parrainage → /r/<code>, la seule forme
 * comptée. Sans code → l'accueil marqué `?src=partage`, honnête et mesurable
 * comme trafic de partage sans attribuer un parrain qui n'existe pas.
 */
export function referralUrl(code) {
  const origin = shareOrigin();
  const clean = String(code || '')
    .trim()
    .toLowerCase();
  if (/^[a-z0-9]{3,32}$/.test(clean)) return `${origin}/r/${clean}`;
  return `${origin}/?src=partage`;
}

/** Le lien wa.me — WhatsApp est le canal, pas une option parmi d'autres. */
export function waHref(message) {
  return `https://wa.me/?text=${encodeURIComponent(message || '')}`;
}

/** `navigator.share` existe-t-il vraiment ici ? (faux sur desktop, souvent). */
export function canNativeShare() {
  return isBrowser() && typeof navigator !== 'undefined' && typeof navigator.share === 'function';
}

const PITCH =
  'La tour monte, tu encaisses avant qu’elle s’effondre. Chaque tour est vérifiable (SHA-256 publié avant les mises), dépôts et retraits par MoMo et Orange Money.';

function payload({ title, text, url }) {
  const full = `${text}\n\n${url}`;
  return { title, text, url, full, waHref: waHref(full) };
}

/**
 * Le message d'un ENCAISSEMENT — le moment où le partage a le plus de valeur.
 *
 * Sans montant ni multiplicateur exploitable, on RETOMBE sur l'invitation : un
 * message qui annonce un gain vide (« encaissé à undefined ») est pire que pas
 * de partage du tout.
 *
 * @param {object}  o
 * @param {string}  [o.multiplier]  déjà formaté (« 4.21× »)
 * @param {string}  [o.payout]      déjà formaté et localisé (« 8 420 FCFA »)
 * @param {string}  [o.code]        code de parrainage du joueur
 * @param {boolean} [o.demo]        gains virtuels → le message le dit
 */
export function buildWinShare({ multiplier, payout, code, demo = false }) {
  const mult = String(multiplier || '').trim();
  const amount = String(payout || '').trim();
  if (!mult && !amount) return buildInviteShare({ code });

  const url = referralUrl(code);
  // « à 4.21× pour +8 420 FCFA » / « à 4.21× » / « +8 420 FCFA » — jamais un trou.
  const feat = mult && amount ? `à ${mult} pour +${amount}` : mult ? `à ${mult}` : `+${amount}`;
  const text = demo
    ? // Un invité n'a encaissé que des crédits virtuels. Le dire dans le message
      // est la seule version acceptable : le destinataire ne voit que ce texte.
      `Je teste PillarPayout en mode DÉMO (crédits virtuels, pas d’argent réel) : encaissé ${feat} de gains démo.\n\n${PITCH}\n\nEssaie la démo gratuitement :`
    : `J’ai encaissé ${feat} sur PillarPayout.\n\n${PITCH}\n\nOuvre mon lien pour jouer :`;
  return payload({ title: 'PillarPayout', text, url });
}

/**
 * Le message d'un REÇU DE RETRAIT — la preuve la plus persuasive du produit.
 *
 * Un gain partagé prouve que le jeu paie en jetons. Un reçu prouve que
 * l'argent SORT — c'est la seule objection qui compte sur ce marché, et c'est
 * la seule chose qu'un ambassadeur peut envoyer sans avoir à être cru sur
 * parole. Le message porte donc la DURÉE et la RÉFÉRENCE, et le lien reste le
 * lien de parrainage : la preuve voyage attribuée, sinon l'ambassadeur travaille
 * gratuitement.
 *
 * JAMAIS DE MONTANT. Ni ici, ni sur le document. Deux raisons qui vont dans le
 * même sens : « payé en 6 minutes » est une preuve, « payé 45 000 FCFA » est une
 * cible peinte sur le dos du joueur dans un groupe de 200 personnes ; et une
 * somme datée publiée par un opérateur pré-licence est une pièce à conviction.
 *
 * L'adresse de vérification est écrite EN TOUTES LETTRES dans le texte, même si
 * elle entre en concurrence avec le lien de parrainage pour le pouce : un reçu
 * que personne ne peut contrôler n'est qu'une image, et le destinataire d'une
 * capture d'écran n'a aucun lien cliquable — il doit pouvoir retaper l'adresse.
 *
 * @param {object} o
 * @param {string} o.ref       la référence publique (« PP-4KD9F2X7 »)
 * @param {string} o.duration  déjà formatée en toutes lettres (« 6 minutes »)
 * @param {string} [o.code]    code de parrainage du joueur
 */
export function buildReceiptShare({ ref, duration, code }) {
  const reference = String(ref || '').trim();
  const delay = String(duration || '').trim();
  // Sans référence il n'y a pas de preuve à partager — on ne bricole pas un
  // message qui annonce un reçu inexistant, on retombe sur l'invitation.
  if (!reference) return buildInviteShare({ code });

  const url = referralUrl(code);
  const origin = shareOrigin().replace(/^https?:\/\//, '');
  const paid = delay ? `payé en ${delay}` : 'payé';
  const text =
    `J’ai retiré mes gains sur PillarPayout : ${paid}.\n\n` +
    `Reçu n° ${reference} — vérifiable par n’importe qui sur ${origin}/recu ` +
    `(aucun montant n’y figure).\n\n${PITCH}\n\nOuvre mon lien pour jouer :`;
  return payload({ title: 'PillarPayout — reçu de retrait', text, url });
}

/** Le message d'INVITATION — pas de gain à raconter, juste le produit. */
export function buildInviteShare({ code } = {}) {
  const url = referralUrl(code);
  const text = `Salut ! Je joue sur PillarPayout. ${PITCH}\n\nOuvre mon lien pour commencer :`;
  return payload({ title: 'PillarPayout', text, url });
}

/**
 * Partage natif si possible, copie sinon.
 *
 * `navigator.share` doit être appelé DANS le geste utilisateur : n'insère
 * jamais d'await avant l'appel. Ne lève jamais. Un abandon de la feuille native
 * (`AbortError`) n'est pas un échec — on ne montre rien au joueur.
 *
 * @returns {Promise<'shared'|'copied'|'cancelled'|'failed'>}
 */
export async function shareOrCopy(p, { where = 'unknown' } = {}) {
  if (!p || !isBrowser()) return 'failed';

  if (canNativeShare()) {
    try {
      // text SANS l'url : la feuille Android colle déjà les deux (voir en-tête).
      await navigator.share({ title: p.title, text: p.text, url: p.url });
      track('share_completed', { where, method: 'native' });
      return 'shared';
    } catch (err) {
      if (err && err.name === 'AbortError') return 'cancelled';
      // NotAllowedError / navigateur capricieux → on retombe sur la copie.
    }
  }

  try {
    await navigator.clipboard.writeText(p.full);
    track('share_completed', { where, method: 'clipboard' });
    return 'copied';
  } catch {}

  // Dernier recours : `execCommand` marche encore dans les WebViews Android
  // anciennes où `navigator.clipboard` exige un contexte sécurisé absent.
  try {
    const ta = document.createElement('textarea');
    ta.value = p.full;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) {
      track('share_completed', { where, method: 'clipboard_legacy' });
      return 'copied';
    }
  } catch {}

  return 'failed';
}

export default {
  shareOrigin,
  referralUrl,
  waHref,
  canNativeShare,
  buildWinShare,
  buildInviteShare,
  buildReceiptShare,
  shareOrCopy,
};
