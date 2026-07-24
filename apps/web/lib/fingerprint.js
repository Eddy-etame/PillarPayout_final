'use client';
// ============================================================================
// lib/fingerprint.js — CLIENT device fingerprint + fraud/referral bridge.
//
// Computes a stable, low-entropy device hash from signals that don't change
// between sessions (UA, platform, screen geometry, timezone, CPU/RAM class, a
// tiny canvas render). It is hashed on the device with Web Crypto (SHA-256) and
// cached in localStorage, so the same phone yields the same token every time —
// which is exactly what the server needs to spot one device wearing many
// accounts. We deliberately DON'T collect anything identifying: the output is a
// one-way digest, and the server re-hashes it with a secret pepper on receipt.
//
// Public API:
//   getFingerprint()      -> Promise<string|null>  cached device hash
//   reportSignal(event)   -> Promise<void>         fire-and-forget telemetry
//   applyReferral(code)   -> Promise<object>       apply a code WITH fingerprint
//
// All functions are SSR-safe (no-op without window) and never throw.
// ============================================================================
import { getSupabase } from '@/lib/supabase/client';

const FP_KEY = 'pp_fp';
let _cached = null;
let _inflight = null;
// One report per event-type per page load — enough to tie the device to the
// account without flooding device_signals with a row on every single bet.
const _reported = new Set();

const isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';

async function sha256Hex(str) {
  // Web Crypto is available in every target browser over https/localhost.
  if (window.crypto?.subtle) {
    const buf = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
    return Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback: cheap non-crypto hash (insecure http contexts). Still stable.
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  return `x${(h >>> 0).toString(16)}`;
}

// A tiny canvas render adds GPU/driver entropy while staying cheap and stable.
function canvasSignal() {
  try {
    const c = document.createElement('canvas');
    c.width = 200;
    c.height = 40;
    const ctx = c.getContext('2d');
    if (!ctx) return '';
    ctx.textBaseline = 'top';
    ctx.font = "14px 'Arial'";
    ctx.fillStyle = '#f60';
    ctx.fillRect(0, 0, 120, 20);
    ctx.fillStyle = '#069';
    ctx.fillText('PillarPayout◆', 2, 15);
    return c.toDataURL().slice(-96);
  } catch {
    return '';
  }
}

function stableSignals() {
  const n = window.navigator || {};
  const s = window.screen || {};
  let tz = '';
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {}
  return [
    n.userAgent || '',
    n.platform || '',
    (n.languages && n.languages.join(',')) || n.language || '',
    n.hardwareConcurrency || '',
    n.deviceMemory || '',
    n.maxTouchPoints || '',
    `${s.width}x${s.height}x${s.colorDepth}`,
    window.devicePixelRatio || '',
    tz,
    // -new Date().getTimezoneOffset() is stable per locale
    (() => {
      try {
        return new Date().getTimezoneOffset();
      } catch {
        return '';
      }
    })(),
    canvasSignal(),
  ].join('|');
}

/** Cached device fingerprint hash. Stable across sessions. */
export async function getFingerprint() {
  if (!isBrowser()) return null;
  if (_cached) return _cached;
  if (_inflight) return _inflight;

  _inflight = (async () => {
    try {
      const saved = localStorage.getItem(FP_KEY);
      if (saved) {
        _cached = saved;
        return saved;
      }
    } catch {}
    let fp = null;
    try {
      fp = await sha256Hex(stableSignals());
    } catch {
      fp = null;
    }
    if (fp) {
      _cached = fp;
      try {
        localStorage.setItem(FP_KEY, fp);
      } catch {}
    }
    return fp;
  })();

  const out = await _inflight;
  _inflight = null;
  return out;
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
 * Fire-and-forget: report this device's fingerprint tied to the signed-in user
 * for the given event ('signup' | 'login' | 'bet' | ...). No session → no-op.
 * Never throws and never blocks the caller.
 */
export async function reportSignal(event) {
  if (!isBrowser()) return;
  const ev = event || 'unknown';
  if (_reported.has(ev)) return; // already sent this event this page load
  try {
    const [fp, token] = await Promise.all([getFingerprint(), accessToken()]);
    if (!token) return; // no session yet — leave un-marked so a later call retries
    _reported.add(ev);
    await fetch('/api/fraud/signal', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ event: event || 'unknown', fingerprint: fp }),
      keepalive: true,
    });
  } catch {
    /* telemetry — swallow */
  }
}

/**
 * Apply a referral code for the signed-in user, WITH the device fingerprint so
 * the server can run its anti-abuse checks. Returns the parsed JSON response
 * ({ ok, ... } or { error }). Safe to call more than once (server is idempotent).
 */
export async function applyReferral(code) {
  if (!isBrowser() || !code) return { ok: false, error: 'no_code' };
  try {
    const [fp, token] = await Promise.all([getFingerprint(), accessToken()]);
    if (!token) return { ok: false, error: 'no_session' };
    const res = await fetch('/api/referral', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ code, fingerprint: fp }),
    });
    return await res.json().catch(() => ({ ok: res.ok }));
  } catch {
    return { ok: false, error: 'network' };
  }
}
