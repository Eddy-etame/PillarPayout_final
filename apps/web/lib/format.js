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
