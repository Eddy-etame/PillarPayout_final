// Shared, framework-free input validators for API route handlers.
//
// The route handlers already validate their own fields; these helpers exist so
// that validation is consistent, and so security-sensitive coercions (URLs,
// bounded numbers, capped strings) have ONE audited implementation instead of
// being re-derived per route. Everything here is pure and throws nothing —
// callers get a normalized value or a sentinel and decide the HTTP response.

// Coerce to a finite number within [min, max]; returns null if out of range/NaN.
export function boundedNumber(value, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  if (integer && !Number.isInteger(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

// Trim + hard-cap a string. Returns '' for non-strings so callers can reject empties.
export function safeString(value, maxLen = 500) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

// One of an allowed set, else null.
export function oneOf(value, allowed) {
  return allowed.includes(value) ? value : null;
}

// ---- Age gate (18+) --------------------------------------------------------
// ONE audited implementation of "how old is this person", shared by the signup
// form, the demo age interstitial and (as documentation of intent) the DB
// trigger. Takes an ISO date string 'YYYY-MM-DD' (the value a native <input
// type="date"> produces) and returns whole years elapsed, or null when the input
// isn't a real, non-future calendar date. Pure, timezone-agnostic (compares the
// Y/M/D components only — no Date math that could drift a day across DST).
export function ageFromDob(dobStr) {
  if (typeof dobStr !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dobStr.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  // Reject impossible dates (e.g. 2005-02-30) by round-tripping through Date.
  const probe = new Date(Date.UTC(y, mo - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== mo - 1 || probe.getUTCDate() !== d) {
    return null;
  }
  const now = new Date();
  const ty = now.getFullYear();
  const tm = now.getMonth() + 1;
  const td = now.getDate();
  if (y > ty || (y === ty && (mo > tm || (mo === tm && d > td)))) return null; // future DOB
  let age = ty - y;
  if (tm < mo || (tm === mo && td < d)) age -= 1; // birthday hasn't happened yet this year
  return age;
}

// localStorage keys for the demo 18+ interstitial. `ok` marks the gate cleared
// (so it never nags again); `dob` carries the captured date forward so an in-game
// demo→signup conversion reuses it instead of asking twice.
export const AGE_STORAGE = { ok: 'pp_age_ok', dob: 'pp_dob' };

// True only when the supplied DOB is a real past date AND the person is >= min.
// Fail-closed: a missing / malformed date is NOT an adult.
export function isAdultDob(dobStr, min = 18) {
  const age = ageFromDob(dobStr);
  return age !== null && age >= min;
}

// Sanitize a click-through / redirect URL destined for a notification or the
// browser. Only same-origin relative paths survive; anything with a scheme
// (javascript:, data:, http://evil, //evil) is rejected down to a safe default.
// This is the guard against open-redirect and script-URL injection via free-text URLs.
export function sanitizeRedirectPath(value, fallback = '/') {
  const s = safeString(value, 512);
  if (!s) return fallback;
  // Must start with a single slash and NOT be protocol-relative ("//host").
  if (!s.startsWith('/') || s.startsWith('//')) return fallback;
  // Reject backslashes (browsers treat "/\evil" as protocol-relative) and control chars.
  if (/[\\\x00-\x1f]/.test(s)) return fallback;
  // Reject any embedded scheme.
  if (/^\/.*:\/\//.test(s) || /(^|[^a-z])javascript:/i.test(s)) return fallback;
  return s;
}
