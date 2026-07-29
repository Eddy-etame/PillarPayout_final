// acquisition.js — shared, dependency-free attribution vocabulary.
//
// Used by BOTH sides so a campaign typed into the admin spend form and a
// campaign arriving in a ?utm_campaign= link collapse onto the same key:
//   /api/attribution  (stamps profiles.acq_*)
//   /api/admin/analytics (groups signups + spend into one row)
//   /admin UI (spend form)
//
// No secrets, safe to import from client components.

// Canonical acquisition channels for the cold start. `autre` is the escape
// hatch — the grouping never depends on this list, it only guides the form.
export const CHANNELS = [
  { value: 'facebook', label: 'Facebook' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'ambassadeur', label: 'Ambassadeur' },
  { value: 'terrain', label: 'Terrain / affiches' },
  { value: 'google', label: 'Google Ads' },
  { value: 'autre', label: 'Autre' },
];

export const CHANNEL_LABEL = Object.fromEntries(CHANNELS.map((c) => [c.value, c.label]));

// The label shown when a player arrived with no attribution at all.
export const DIRECT = 'direct';
export const NO_CAMPAIGN = 'aucune';

// Normalise any free string into a stable grouping token:
//   "  Ambassadeur — Douala!! " → "ambassadeur-douala"
// Lowercase, accent-folded, non-alphanumerics collapsed to '-', 48 chars max.
// Returns '' for anything empty/unusable so callers can decide the fallback.
export function slug(value) {
  if (value == null) return '';
  let s = String(value);
  try {
    s = s.normalize('NFD').replace(/[̀-ͯ]/g, '');
  } catch {
    /* runtimes without full Unicode data — the regex below still applies */
  }
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

// The single grouping key a signup and a spend row must agree on.
export function acqKey(channel, campaign) {
  return `${slug(channel) || DIRECT}::${slug(campaign) || NO_CAMPAIGN}`;
}

// Read first-touch attribution out of a URL query string (utm_* plus the short
// aliases a WhatsApp/affiche link realistically carries). Returns null when the
// URL carries nothing — first touch must not be overwritten by an empty visit.
export function readAttributionFromSearch(search) {
  let params;
  try {
    params = new URLSearchParams(search || '');
  } catch {
    return null;
  }
  const source = slug(params.get('utm_source') || params.get('src') || '');
  const medium = slug(params.get('utm_medium') || params.get('md') || '');
  const campaign = slug(params.get('utm_campaign') || params.get('camp') || '');
  if (!source && !medium && !campaign) return null;
  return { source, medium, campaign };
}

export default { CHANNELS, CHANNEL_LABEL, DIRECT, NO_CAMPAIGN, slug, acqKey, readAttributionFromSearch };
