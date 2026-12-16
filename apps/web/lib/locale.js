// ============================================================================
// locale.js — locale + purchasing-power pricing (AURUM cinematic foundation)
//
// Bet sizing is set by LOCAL PURCHASING POWER, not FX. 100 FCFA is a real,
// psychologically-"small" stake in Douala; its FX-equivalent (~0.16€) would feel
// like dust in Paris. So each market gets a hand-tuned floor, default ladder and
// step that FEEL right locally — a fair, human minimum bet everywhere.
//
//   import { detectLocale, getLocale, formatMoney, LOCALES } from '@/lib/locale';
//
//   const loc = await detectLocale();   // { country, currency, symbol, minBet,
//                                       //   defaultBet:[a,b], step, abVariant, ... }
//   formatMoney(1500, loc)              // "1 500 FCFA"  (locale-aware grouping)
//   getLocale()                         // sync: cached result or FCFA fallback
//
// Geo-detection is client-side and best-effort: Accept-Language hint + one
// lightweight IP-geo fetch, with a hard graceful fallback to Cameroon / FCFA.
// The default-bet A/B variant is chosen deterministically per device and
// exposed as `abVariant` ('A'|'B') for analytics attribution.
// ============================================================================

// ---- market table (purchasing-power tuned, NOT FX) -------------------------
// minBet / defaultBet / step are in each currency's MAJOR unit shown to users.
export const LOCALES = {
  // ---- Central & West Africa — FCFA (XOF/XAF). The home market. ----
  CM: { country: 'CM', name: 'Cameroun', currency: 'XAF', symbol: 'FCFA', locale: 'fr-CM', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  CI: { country: 'CI', name: "Côte d'Ivoire", currency: 'XOF', symbol: 'FCFA', locale: 'fr-CI', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  SN: { country: 'SN', name: 'Sénégal', currency: 'XOF', symbol: 'FCFA', locale: 'fr-SN', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  BF: { country: 'BF', name: 'Burkina Faso', currency: 'XOF', symbol: 'FCFA', locale: 'fr-BF', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  ML: { country: 'ML', name: 'Mali', currency: 'XOF', symbol: 'FCFA', locale: 'fr-ML', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  TG: { country: 'TG', name: 'Togo', currency: 'XOF', symbol: 'FCFA', locale: 'fr-TG', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  BJ: { country: 'BJ', name: 'Bénin', currency: 'XOF', symbol: 'FCFA', locale: 'fr-BJ', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  GA: { country: 'GA', name: 'Gabon', currency: 'XAF', symbol: 'FCFA', locale: 'fr-GA', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },

  // ---- Anglophone Africa — FCFA too, for now (owner's rule, 2026-12-16:
  // "in Africa, we'll use FCFA"). The room settles in FCFA; quoting ₦/GH₵/KSh
  // promised a currency no wallet holds. Copy stays English via `locale`.
  NG: { country: 'NG', name: 'Nigeria', currency: 'XAF', symbol: 'FCFA', locale: 'en-NG', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  GH: { country: 'GH', name: 'Ghana', currency: 'XAF', symbol: 'FCFA', locale: 'en-GH', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },
  KE: { country: 'KE', name: 'Kenya', currency: 'XAF', symbol: 'FCFA', locale: 'en-KE', minBet: 100, defaultBet: [250, 500], step: 100, maxBet: 500000 },

  // ---- Europe — EUR (real small stake ~0.20€) ----
  FR: { country: 'FR', name: 'France', currency: 'EUR', symbol: '€', locale: 'fr-FR', minBet: 0.2, defaultBet: [1, 2], step: 0.2, maxBet: 1000, decimals: 2 },
  BE: { country: 'BE', name: 'Belgique', currency: 'EUR', symbol: '€', locale: 'fr-BE', minBet: 0.2, defaultBet: [1, 2], step: 0.2, maxBet: 1000, decimals: 2 },

  // ---- Brazil — Real ----
  BR: { country: 'BR', name: 'Brasil', currency: 'BRL', symbol: 'R$', locale: 'pt-BR', minBet: 1, defaultBet: [2, 5], step: 1, maxBet: 5000, decimals: 2 },
  // ---- India — Rupee ----
  IN: { country: 'IN', name: 'India', currency: 'INR', symbol: '₹', locale: 'en-IN', minBet: 10, defaultBet: [20, 50], step: 10, maxBet: 100000 },
};

export const FALLBACK = LOCALES.CM;

// ---- the currency rule: LOCATION decides (owner, 2026-12-16) ----------------
//   Europe → euros. Africa → FCFA (for now). Elsewhere → the table above, else
//   the home market. A country without its own row inherits its region's row
//   instead of silently landing on Cameroon: a visitor from Germany used to be
//   quoted in FCFA, one from Morocco too, by accident rather than by rule.
const AFRICA = new Set(('DZ AO BJ BW BF BI CV CM CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW ' +
  'KE LS LR LY MG MW ML MR MU MA MZ NA NE NG RW ST SN SC SL SO ZA SS SD TZ TG TN UG EH ZM ZW').split(' '));
const EUROPE = new Set(('AD AL AT BA BE BG BY CH CY CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS ' +
  'IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS SE SI SK SM UA VA XK').split(' '));
// Language of the copy, per country, when the region row is borrowed.
const ANGLO = new Set('BW GM GH KE LS LR MW MU NA NG RW SC SL SO ZA SS SD TZ UG ZM ZW GB IE MT GG JE IM GI'.split(' '));
const LUSO = new Set('AO CV GW MZ ST PT'.split(' '));

/** The locale row for a country code, by the rule above. Null if unknown. */
export function localeFor(cc) {
  const c = String(cc || '').toUpperCase();
  if (!c) return null;
  if (LOCALES[c]) return LOCALES[c];
  const FRANCO_EU = c === 'FR' || c === 'BE' || c === 'CH' || c === 'LU' || c === 'MC';
  const lang = ANGLO.has(c) ? 'en' : LUSO.has(c) ? 'pt' : EUROPE.has(c) && !FRANCO_EU ? 'en' : 'fr';
  if (AFRICA.has(c)) return { ...LOCALES.CM, country: c, name: c, locale: `${lang}-${c}` };
  if (EUROPE.has(c)) return { ...LOCALES.FR, country: c, name: c, locale: `${lang}-${c}` };
  return null;
}

// ---- money formatting ------------------------------------------------------
const fmtCache = new Map();
function grouper(loc) {
  const key = `${loc.locale}:${loc.decimals || 0}`;
  if (fmtCache.has(key)) return fmtCache.get(key);
  const nf = new Intl.NumberFormat(loc.locale || 'fr-CM', {
    minimumFractionDigits: 0,
    maximumFractionDigits: loc.decimals || 0,
  });
  fmtCache.set(key, nf);
  return nf;
}

/**
 * Format an amount for a locale. Symbol goes where the market expects it:
 * FCFA is a suffix ("1 500 FCFA"); €, ₦, ₹, R$ are prefixes ("₦ 500").
 * @param {number} amount
 * @param {object} [loc]  a LOCALES entry (defaults to the current/cached locale)
 */
export function formatMoney(amount, loc = getLocale()) {
  const l = loc || FALLBACK;
  const n = grouper(l).format(Number(amount) || 0);
  // Suffix currencies (African CFA + naira-word markets read cleaner suffixed).
  if (l.symbol === 'FCFA') return `${n} FCFA`;
  // Prefix currencies with a hair space so "₦500" doesn't collide.
  return `${l.symbol} ${n}`;
}

/**
 * Just the grouped number, no symbol — for inputs/chips that render the symbol
 * separately. Locale- and decimals-aware. e.g. 12500 -> "12 500", 0.2 -> "0,20".
 */
export function formatAmount(amount, loc = getLocale()) {
  return grouper(loc || FALLBACK).format(Number(amount) || 0);
}

// ---- purchasing-power preset ladders --------------------------------------
// Snap a raw value to the market's step + decimal precision so every preset,
// stepper tick and clamp lands on a "clean" local amount.
export function snapAmount(v, loc = getLocale()) {
  const l = loc || FALLBACK;
  const step = l.step || 1;
  const dec = l.decimals || 0;
  const f = 10 ** dec;
  return Math.round((Math.round((Number(v) || 0) / step) * step) * f) / f;
}

// Bet quick-picks: fixed purchasing-power ratios × the market floor. For FCFA
// (min 100) this reproduces the classic 100/500/1k/2.5k/5k/10k ladder; every
// other market gets the same feel scaled to its own floor.
const BET_LADDER = [1, 5, 10, 25, 50, 100];
export function betPresets(loc = getLocale()) {
  const l = loc || FALLBACK;
  return BET_LADDER.map((m) => snapAmount(m * l.minBet, l)).filter((v) => v <= (l.maxBet ?? Infinity));
}

// Deposits sit ~10x above the bet floor (FCFA: 1 000 minimum). Same ratio for
// every market so the recharge screen feels local everywhere.
export function depositMin(loc = getLocale()) {
  const l = loc || FALLBACK;
  return snapAmount(l.minBet * 10, l);
}
const DEPOSIT_LADDER = [1, 2.5, 5, 10, 25, 50];
export function depositPresets(loc = getLocale()) {
  const l = loc || FALLBACK;
  const base = depositMin(l);
  return DEPOSIT_LADDER.map((m) => snapAmount(m * base, l)).filter((v) => v <= (l.maxBet ?? Infinity));
}

// ---- A/B default-bet variant ----------------------------------------------
// Deterministic per device so a user always sees the same variant, and we can
// attribute conversion. defaultBet is [A, B]; variant picks the index.
const AB_KEY = 'pp:ab:defaultbet';
export function getAbVariant() {
  if (typeof window === 'undefined') return 'A';
  try {
    let v = localStorage.getItem(AB_KEY);
    if (v !== 'A' && v !== 'B') {
      v = Math.random() < 0.5 ? 'A' : 'B';
      localStorage.setItem(AB_KEY, v);
    }
    return v;
  } catch {
    return 'A';
  }
}

/** Resolve a single suggested default bet from the [A,B] ladder + variant. */
export function resolveDefaultBet(loc, variant = getAbVariant()) {
  const ladder = loc.defaultBet || [loc.minBet, loc.minBet];
  return variant === 'B' ? (ladder[1] ?? ladder[0]) : ladder[0];
}

// ---- detection -------------------------------------------------------------
let _cached = null; // last resolved locale (sync accessor)

function withAb(base) {
  const abVariant = getAbVariant();
  return { ...base, abVariant, defaultBetResolved: resolveDefaultBet(base, abVariant) };
}

/** Synchronous best-guess: cached detection, else Accept-Language, else FCFA. */
export function getLocale() {
  if (_cached) return _cached;
  if (typeof navigator !== 'undefined') {
    const cc = countryFromLanguage(navigator.language || (navigator.languages && navigator.languages[0]));
    if (cc && localeFor(cc)) return withAb(localeFor(cc));
  }
  return withAb(FALLBACK);
}

function countryFromLanguage(lang) {
  if (!lang) return null;
  const parts = String(lang).split('-');
  if (parts[1]) {
    const cc = parts[1].toUpperCase();
    if (localeFor(cc)) return cc;
  }
  // Bare language (no region tag) is NOT a country signal, and guessing one
  // changes the CURRENCY the player sees. This used to map en -> NG, so any
  // English browser without a CDN geo header — including an anglophone
  // Cameroonian, and ~20% of Cameroon is anglophone — was quoted in ₦ Naira
  // on a Cameroon-first product. Seeing a foreign currency reads as "this is
  // not for me" and kills the funnel before the first bet.
  //
  // Exact regional tags are still honoured above (en-NG, fr-CM, pt-BR…). For a
  // bare language we return null so the caller lands on FALLBACK (Cameroon /
  // FCFA) — the home market — and the CDN's real country header (checked first
  // in production via /api/geo) still overrides it for genuine foreign traffic.
  // French is the exception worth keeping: it IS the home market's language.
  return parts[0].toLowerCase() === 'fr' ? 'CM' : null;
}

/**
 * Best-effort async geo-detect. Tries a free IP-geo endpoint (no key, HTTPS),
 * falls back to Accept-Language, then hard-falls back to Cameroon / FCFA.
 * Caches the result for getLocale(). Never throws.
 * @returns {Promise<object>} resolved locale with abVariant + defaultBetResolved
 */
export async function detectLocale({ timeoutMs = 2500 } = {}) {
  // Start from the language guess so we always have a sane answer instantly.
  let base = getLocale();

  if (typeof fetch === 'function') {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      // Same-origin: /api/geo reads the country off the CDN/proxy headers. This
      // used to call ipapi.co directly, which logged a CORS console error on
      // every page load whenever that keyless service rate-limited us, and put a
      // third-party RTT on the critical path. See app/api/geo/route.js.
      const res = await fetch('/api/geo', { signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) {
        const data = await res.json();
        const cc = String(data.country || '').toUpperCase();
        if (localeFor(cc)) base = localeFor(cc);
      }
    } catch {
      /* offline / blocked / timeout — keep the language guess */
    }
  }

  _cached = withAb(base);
  return _cached;
}

const localeApi = { LOCALES, FALLBACK, detectLocale, getLocale, formatMoney, formatAmount, snapAmount, betPresets, depositMin, depositPresets, resolveDefaultBet, getAbVariant };
export default localeApi;
