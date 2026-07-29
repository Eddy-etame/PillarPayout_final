// ============================================================================
// seo.js — the single source of truth for every crawlable signal the app emits.
//
// One table (ROUTES) describes each route's title / description / keywords /
// index policy, and one helper (buildMetadata) turns an entry into a complete
// Next 14 Metadata object: canonical, hreflang alternates for every launch
// market, OpenGraph, Twitter card, robots directives and the generated OG image.
//
//   // in app/<route>/layout.jsx (a server component, so client pages keep working)
//   export const metadata = buildMetadata('/play');
//
// JSON-LD lives here too (organizationLd, websiteLd, breadcrumbLd, faqLd, …) so
// the entity graph is written once and reused, never re-typed per page.
//
// Copy is FRENCH-FIRST: Cameroon is the launch market and fr-CM is the site's
// declared language. English/Portuguese markets are reached through hreflang on
// the same URLs (the app localises currency + copy client-side via lib/locale).
// ============================================================================

import { LOCALES } from './locale';

// ---------------------------------------------------------------------------
// 0. Site identity
// ---------------------------------------------------------------------------
export const SITE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL ||
  (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : '') ||
  'https://pillarpayout.com'
).replace(/\/$/, '');

export const SITE_NAME = 'PillarPayout';
export const SITE_TAGLINE = 'Vérifiez. Jouez. Encaissez.';
export const DEFAULT_LOCALE = 'fr_CM';
export const SUPPORT_EMAIL = 'support@pillarpayout.com';
export const TWITTER_HANDLE = '@pillarpayout';

/** Absolute URL for a site-relative path. */
export const abs = (path = '/') => `${SITE_URL}${path.startsWith('/') ? path : `/${path}`}`;

// ---------------------------------------------------------------------------
// 1. Markets → hreflang
//
// The app serves ONE URL per route and localises currency, bet ladders and copy
// at runtime (lib/locale.js). So every launch market legitimately maps to the
// same URL, and hreflang is what tells Google which market that URL serves.
// Derived from LOCALES so adding a market in locale.js lights it up here too.
// ---------------------------------------------------------------------------
export const MARKET_TAGS = Object.values(LOCALES).map((l) => l.locale); // e.g. 'fr-CM'

/** Bare language tags we also want to claim, ordered by launch priority. */
const LANGUAGE_TAGS = ['fr', 'en', 'pt'];

/** OpenGraph `og:locale:alternate` values (underscored form). */
export const OG_ALTERNATE_LOCALES = MARKET_TAGS.filter((t) => t.replace('-', '_') !== DEFAULT_LOCALE).map((t) =>
  t.replace('-', '_')
);

/**
 * hreflang map for a path: every market + bare language + x-default, all
 * resolving to the same absolute URL (the page genuinely serves them all).
 */
export function alternateLanguages(path) {
  const url = abs(path);
  const languages = {};
  for (const tag of LANGUAGE_TAGS) languages[tag] = url;
  for (const tag of MARKET_TAGS) languages[tag] = url;
  languages['x-default'] = url;
  return languages;
}

// ---------------------------------------------------------------------------
// 2. Keywords — shared spine + per-route additions
// ---------------------------------------------------------------------------
const CORE_KEYWORDS = [
  'PillarPayout',
  'jeu de crash',
  'crash game',
  'équité prouvable',
  'provably fair',
  'Mobile Money',
  'MTN MoMo',
  'Orange Money',
  'FCFA',
  'Cameroun',
  'pari en ligne',
  'multiplicateur',
  'encaisser',
];

// ---------------------------------------------------------------------------
// 3. The route table — EVERY route in app/ has an entry
// ---------------------------------------------------------------------------
export const ROUTES = {
  '/': {
    title: `${SITE_NAME} — ${SITE_TAGLINE}`,
    // Home overrides the title template so the brand isn't doubled.
    absoluteTitle: true,
    ogTitle: 'PillarPayout — le jeu de crash vérifiable',
    description:
      'Le jeu de crash équitable et vérifiable. Le pilier monte, le multiplicateur grimpe : encaissez avant la chute. Chaque tour est vérifiable par vous, dépôts et retraits en Mobile Money (MTN MoMo, Orange Money) en FCFA.',
    keywords: ['jeu de crash Cameroun', 'gagner de l’argent en ligne', 'crash game FCFA', 'PillarPayout Cameroun'],
    index: true,
    priority: 1,
    changeFrequency: 'daily',
    breadcrumb: null,
    ogKicker: 'Le jeu de crash vérifiable',
  },

  '/play': {
    title: 'Jouer',
    ogTitle: 'Jouer — le pilier monte, encaissez avant la chute',
    description:
      'Rejoignez la table en direct : misez à partir de 100 FCFA, suivez le pilier monter en temps réel et encaissez avant l’effondrement. Encaissement automatique, assurance de mise et hash du tour visibles à chaque manche.',
    keywords: ['jouer au crash', 'mise en direct', 'encaissement automatique', 'auto cashout', 'tour en direct'],
    index: true,
    priority: 0.9,
    changeFrequency: 'always',
    breadcrumb: 'Jouer',
    ogKicker: 'Table en direct',
  },

  '/wallet': {
    title: 'Recharge & retraits',
    ogTitle: 'Recharge & retraits — MTN MoMo et Orange Money',
    description:
      'Rechargez votre solde et retirez vos gains en Mobile Money : MTN MoMo et Orange Money, en FCFA, dépôt minimum 1 000 FCFA. Transactions traitées côté serveur, historique complet et retraits vérifiés.',
    keywords: ['dépôt Mobile Money', 'retrait MoMo', 'recharge FCFA', 'Orange Money dépôt', 'retirer ses gains'],
    index: true,
    priority: 0.7,
    changeFrequency: 'monthly',
    breadcrumb: 'Recharge',
    ogKicker: 'Mobile Money',
  },

  '/fairness': {
    title: 'Équité prouvable',
    ogTitle: 'Équité prouvable — recalculez chaque tour vous-même',
    description:
      'La preuve, pas la promesse : graine serveur engagée avant le tour (commit–reveal), HMAC-SHA256, avantage de la maison affiché. Recalculez le point de crash de n’importe quel tour directement dans votre navigateur.',
    keywords: [
      'équité prouvable',
      'provably fair',
      'HMAC-SHA256',
      'commit reveal',
      'vérifier un tour',
      'avantage de la maison',
    ],
    index: true,
    priority: 0.8,
    changeFrequency: 'monthly',
    breadcrumb: 'Équité prouvable',
    ogKicker: 'Provably fair',
  },

  '/tournaments': {
    title: 'Tournois',
    ogTitle: 'Tournois — cagnottes hebdomadaires et classement',
    description:
      'Tournois réguliers et hebdomadaires : droit d’entrée en FCFA, cagnotte partagée, compte à rebours en direct et classement général. Suivez vos tournois et grimpez au classement.',
    keywords: ['tournoi de crash', 'cagnotte', 'classement joueurs', 'tournoi hebdomadaire', 'prize pool FCFA'],
    index: true,
    priority: 0.7,
    changeFrequency: 'daily',
    breadcrumb: 'Tournois',
    ogKicker: 'Compétition',
  },

  '/community': {
    title: 'Objectifs communautaires',
    ogTitle: 'Objectifs communautaires — gagnez ensemble',
    description:
      'Des objectifs partagés par toute la communauté PillarPayout : contribuez, suivez la progression collective en direct et débloquez des récompenses pour tous les participants.',
    keywords: ['objectifs communautaires', 'récompenses partagées', 'communauté joueurs', 'community goals'],
    index: true,
    priority: 0.6,
    changeFrequency: 'daily',
    breadcrumb: 'Communauté',
    ogKicker: 'Communauté',
  },

  '/support': {
    title: 'Support & FAQ',
    ogTitle: 'Support & FAQ — toutes vos réponses',
    description:
      'Centre d’aide PillarPayout : comment jouer, comment fonctionne l’équité prouvable, dépôts et retraits Mobile Money, limites de mise, compte et contact direct du support.',
    keywords: ['aide PillarPayout', 'FAQ crash game', 'contacter le support', 'problème de dépôt', 'limites de mise'],
    index: true,
    priority: 0.6,
    changeFrequency: 'monthly',
    breadcrumb: 'Support',
    ogKicker: 'Centre d’aide',
  },

  '/legal': {
    title: 'Mentions légales & jeu responsable',
    ogTitle: 'Conditions, confidentialité & jeu responsable',
    description:
      'Conditions d’utilisation, politique de confidentialité et jeu responsable de PillarPayout : âge minimum 18 ans, limites de dépôt et de mise, auto-exclusion et protection de vos données.',
    keywords: ['conditions d’utilisation', 'confidentialité', 'jeu responsable', '18 ans', 'auto-exclusion'],
    index: true,
    priority: 0.4,
    changeFrequency: 'yearly',
    breadcrumb: 'Légal',
    ogKicker: 'Jeu responsable',
  },

  '/auth': {
    title: 'Connexion & inscription',
    ogTitle: 'Créer un compte PillarPayout',
    description:
      'Connectez-vous ou créez votre compte PillarPayout en quelques secondes avec votre numéro de téléphone (code OTP) ou votre e-mail. Réservé aux personnes de 18 ans et plus.',
    keywords: ['connexion', 'inscription', 'créer un compte', 'OTP téléphone', 'se connecter PillarPayout'],
    // Indexable (it is a real landing surface for referral links) but never a
    // preferred entry point in search ranking terms.
    index: true,
    priority: 0.5,
    changeFrequency: 'yearly',
    breadcrumb: 'Connexion',
    ogKicker: 'Rejoindre',
  },

  '/recu': {
    title: 'Vérifier un reçu de retrait',
    ogTitle: 'Vérifier un reçu de retrait PillarPayout',
    description:
      'Quelqu’un vous a envoyé un reçu de retrait PillarPayout ? Recopiez sa référence et sa clé : nous confirmons s’il est authentique et en combien de temps le retrait a été payé. Aucun montant, aucun solde, aucune identité n’est affiché.',
    keywords: ['vérifier un reçu', 'preuve de paiement', 'retrait payé', 'PillarPayout paie', 'reçu de retrait'],
    index: true,
    priority: 0.6,
    changeFrequency: 'monthly',
    breadcrumb: 'Vérifier un reçu',
    ogKicker: 'Preuve de paiement',
  },

  // --- Private / operational surfaces: crawlable but explicitly not indexed --
  '/profile': {
    title: 'Mon profil',
    description:
      'Votre solde, vos statistiques de jeu, votre historique de mises et votre programme de parrainage PillarPayout.',
    keywords: [],
    index: false,
    breadcrumb: 'Profil',
    ogKicker: 'Espace joueur',
  },

  '/profile/ambassador': {
    title: 'Parrainage & ambassadeur',
    description:
      'Votre code de parrainage, votre lien de partage et vos chiffres réels : clics, inscriptions, filleuls actifs et gains de parrainage PillarPayout.',
    keywords: [],
    index: false,
    breadcrumb: 'Parrainage',
    ogKicker: 'Espace joueur',
  },

  '/profile/verification': {
    title: 'Vérification d’identité',
    description:
      'Vérifiez votre identité pour débloquer les retraits sur PillarPayout. Deux minutes, une seule fois.',
    keywords: [],
    index: false,
    breadcrumb: 'Vérification',
    ogKicker: 'Espace joueur',
  },

  '/admin': {
    title: 'Console d’administration',
    description: 'Console interne PillarPayout.',
    keywords: [],
    index: false,
    breadcrumb: 'Admin',
    ogKicker: 'Interne',
  },

  '/play/t3dtest': {
    title: 'Banc de test Tower3D',
    description: 'Banc de test visuel interne pour la scène 3D.',
    keywords: [],
    index: false,
    breadcrumb: 'Banc de test',
    ogKicker: 'Interne',
  },
};

// ---------------------------------------------------------------------------
// 4. OG image URL (served by app/og/route.jsx via next/og ImageResponse)
// ---------------------------------------------------------------------------
export function ogImageUrl() {
  // STATIC on purpose. This used to build `/og?t=…&k=…`, rendered live by
  // app/og/route.jsx via next/og — and that route reset the connection instantly
  // (0.03s, no response) for browsers AND for Twitterbot / facebookexternalhit /
  // WhatsApp / LinkedInBot. Every og:image on every route was dead, so every
  // share rendered a bare link.
  //
  // A prebuilt file removes the whole failure class: no runtime renderer, no
  // WASM, no cold start — and crawlers ABANDON slow image endpoints, so static
  // is also the faster, more reliable choice for previews.
  // Regenerate with scratchpad/make_og.py (inlines the real brand PNG).
  return abs('/og.png');
}

// ---------------------------------------------------------------------------
// 5. buildMetadata — one route entry → a full Next 14 Metadata object
// ---------------------------------------------------------------------------
/**
 * @param {string} path        route path, e.g. '/play' (must exist in ROUTES)
 * @param {object} [overrides] shallow-merged on top of the produced object
 */
export function buildMetadata(path, overrides = {}) {
  const r = ROUTES[path];
  if (!r) throw new Error(`[seo] no ROUTES entry for "${path}"`);

  const url = abs(path);
  const image = ogImageUrl(path);
  const title = r.absoluteTitle ? { absolute: r.title } : r.title;
  const ogTitle = r.ogTitle || (r.absoluteTitle ? r.title : `${r.title} · ${SITE_NAME}`);
  const keywords = [...new Set([...(r.keywords || []), ...CORE_KEYWORDS])];

  return {
    title,
    description: r.description,
    keywords,
    alternates: {
      canonical: url,
      languages: alternateLanguages(path),
    },
    robots: r.index
      ? {
          index: true,
          follow: true,
          googleBot: {
            index: true,
            follow: true,
            'max-image-preview': 'large',
            'max-snippet': -1,
            'max-video-preview': -1,
          },
        }
      : { index: false, follow: false, googleBot: { index: false, follow: false } },
    openGraph: {
      type: 'website',
      siteName: SITE_NAME,
      url,
      title: ogTitle,
      description: r.description,
      locale: DEFAULT_LOCALE,
      alternateLocale: OG_ALTERNATE_LOCALES,
      images: [{ url: image, width: 1200, height: 630, alt: `${SITE_NAME} — ${r.ogKicker || SITE_TAGLINE}`, type: 'image/png' }],
    },
    twitter: {
      card: 'summary_large_image',
      site: TWITTER_HANDLE,
      creator: TWITTER_HANDLE,
      title: ogTitle,
      description: r.description,
      images: [image],
    },
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 6. JSON-LD builders
//
// Emitted as <script type="application/ld+json"> data blocks. Data blocks are
// not executable script, so the nonce CSP in middleware.js does not gate them.
// ---------------------------------------------------------------------------

/** The publisher entity. Referenced by @id everywhere else. */
export function organizationLd() {
  return {
    '@type': 'Organization',
    '@id': abs('/#organization'),
    name: SITE_NAME,
    alternateName: 'Pillar Payout',
    url: SITE_URL,
    logo: {
      '@type': 'ImageObject',
      '@id': abs('/#logo'),
      url: abs('/icons/icon-512.png'),
      contentUrl: abs('/icons/icon-512.png'),
      width: 512,
      height: 512,
      caption: SITE_NAME,
    },
    image: { '@id': abs('/#logo') },
    slogan: SITE_TAGLINE,
    description:
      'PillarPayout édite un jeu de crash à équité prouvable, jouable en FCFA avec dépôts et retraits Mobile Money.',
    email: SUPPORT_EMAIL,
    areaServed: Object.values(LOCALES).map((l) => ({ '@type': 'Country', name: l.name, identifier: l.country })),
    knowsLanguage: LANGUAGE_TAGS,
    contactPoint: [
      {
        '@type': 'ContactPoint',
        contactType: 'customer support',
        email: SUPPORT_EMAIL,
        availableLanguage: ['French', 'English'],
        areaServed: Object.keys(LOCALES),
      },
    ],
  };
}

/** The site entity + the sitelinks search box action. */
export function websiteLd() {
  return {
    '@type': 'WebSite',
    '@id': abs('/#website'),
    url: SITE_URL,
    name: SITE_NAME,
    description: ROUTES['/'].description,
    inLanguage: MARKET_TAGS,
    publisher: { '@id': abs('/#organization') },
    potentialAction: [
      {
        '@type': 'SearchAction',
        target: { '@type': 'EntryPoint', urlTemplate: abs('/support?q={search_term_string}') },
        'query-input': 'required name=search_term_string',
      },
    ],
  };
}

/** The game itself — helps AI answer engines describe the product correctly. */
export function gameLd() {
  return {
    '@type': 'Game',
    '@id': abs('/#game'),
    name: SITE_NAME,
    url: abs('/play'),
    description: ROUTES['/'].description,
    inLanguage: MARKET_TAGS,
    genre: ['Crash game', 'Jeu de hasard', 'Casual'],
    gamePlatform: ['Web browser', 'Progressive Web App', 'Android', 'iOS'],
    playMode: 'MultiPlayer',
    numberOfPlayers: { '@type': 'QuantitativeValue', minValue: 1 },
    publisher: { '@id': abs('/#organization') },
    audience: { '@type': 'PeopleAudience', suggestedMinAge: 18 },
    image: { '@id': abs('/#logo') },
  };
}

/** BreadcrumbList for a route. Home-only routes get null (no breadcrumb). */
export function breadcrumbLd(path) {
  const r = ROUTES[path];
  if (!r || !r.breadcrumb) return null;
  const segments = path.split('/').filter(Boolean);
  const items = [{ name: 'Accueil', url: SITE_URL }];
  let acc = '';
  for (const seg of segments) {
    acc += `/${seg}`;
    items.push({ name: ROUTES[acc]?.breadcrumb || seg, url: abs(acc) });
  }
  return {
    '@type': 'BreadcrumbList',
    '@id': abs(`${path}#breadcrumb`),
    itemListElement: items.map((it, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: it.name,
      item: it.url,
    })),
  };
}

/** WebPage node tying a route to the site + breadcrumb + publisher. */
export function webPageLd(path) {
  const r = ROUTES[path];
  if (!r) return null;
  const crumb = breadcrumbLd(path);
  return {
    '@type': 'WebPage',
    '@id': abs(`${path}#webpage`),
    url: abs(path),
    name: r.absoluteTitle ? r.title : `${r.title} · ${SITE_NAME}`,
    description: r.description,
    inLanguage: 'fr-CM',
    isPartOf: { '@id': abs('/#website') },
    about: { '@id': abs('/#organization') },
    primaryImageOfPage: { '@id': abs('/#logo') },
    ...(crumb ? { breadcrumb: { '@id': crumb['@id'] } } : {}),
  };
}

/** FAQPage from [{ q, a }] plain-text pairs. */
export function faqLd(path, faqs) {
  return {
    '@type': 'FAQPage',
    '@id': abs(`${path}#faq`),
    inLanguage: 'fr-CM',
    isPartOf: { '@id': abs('/#website') },
    mainEntity: faqs.map(({ q, a }) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  };
}

/**
 * Wrap nodes into a single @graph document. Always prefer ONE graph per page
 * over many loose scripts — it lets nodes reference each other by @id.
 */
export function jsonLdGraph(...nodes) {
  return { '@context': 'https://schema.org', '@graph': nodes.filter(Boolean) };
}
