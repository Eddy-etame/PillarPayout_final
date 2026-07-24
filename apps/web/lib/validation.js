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
