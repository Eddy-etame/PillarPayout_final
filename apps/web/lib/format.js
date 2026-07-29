// Shared formatting helpers (AURUM foundation).
// FCFA is the market currency; French Cameroon locale groups with thin spaces:
//   12500 -> "12 500 FCFA".  Numbers render in IBM Plex Mono everywhere.

const NUM = new Intl.NumberFormat('fr-CM', { maximumFractionDigits: 0 });

/** Group a number the fr-CM way (no currency word). e.g. 12500 -> "12 500" */
export function formatNumber(n) {
  return NUM.format(Math.round(Number(n) || 0));
}

/** Money with the FCFA suffix. e.g. 12500 -> "12 500 FCFA" */
export function formatFCFA(n) {
  return `${formatNumber(n)} FCFA`;
}

/** Crash / cashout multiplier. e.g. 2.4 -> "2.40×" */
export function formatMultiplier(m, digits = 2) {
  const v = Number(m);
  if (!Number.isFinite(v)) return '—';
  return `${v.toFixed(digits)}×`;
}

/** Bucket a crash point for color coding: 'low' | 'mid' | 'high'. */
export function multiplierTier(m) {
  const v = Number(m) || 0;
  if (v < 2) return 'low';
  if (v < 10) return 'mid';
  return 'high';
}

// ---------------------------------------------------------------------------
// DURATIONS — how long WE took.
//
// On a withdrawal receipt the duration is the headline: it is the one number we
// are free to publish (times and counts, never amounts) and the only one that
// answers the question this market actually asks — "do they pay, and how fast".
// It is set in the same monumental type a multiplier gets, so it has to survive
// being read at thumbnail size in a WhatsApp thread.
//
// Never rounds up. A payout that took 61 s reads "1 min", never "2 min": the
// whole artefact is worthless the day one player can show we inflated it.
// ---------------------------------------------------------------------------

/** Compact, for monumental display. "< 1 min" · "6 min" · "1 h 12" · "2 j 4 h" */
export function formatDuration(ms) {
  const s = Math.max(0, Math.floor(Number(ms) || 0) / 1000);
  if (s < 60) return '< 1 min';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) {
    const rem = m % 60;
    return rem ? `${h} h ${String(rem).padStart(2, '0')}` : `${h} h`;
  }
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH ? `${d} j ${remH} h` : `${d} j`;
}

/** Prose, for a sentence. "moins d’une minute" · "6 minutes" · "1 h 12" */
export function durationPhrase(ms) {
  const s = Math.max(0, Math.floor(Number(ms) || 0) / 1000);
  if (s < 60) return 'moins d’une minute';
  const m = Math.floor(s / 60);
  if (m === 1) return 'une minute';
  if (m < 60) return `${m} minutes`;
  return formatDuration(ms);
}
