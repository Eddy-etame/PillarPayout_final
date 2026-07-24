// PillarPayout — edge middleware: the request-time security layer.
//
// Responsibilities (in order, cheapest checks first):
//   1. Block obvious vulnerability scanners by path (/.env, /wp-admin, …).
//   2. On /api/*: reject non-browser scraping tools by User-Agent, enforce a
//      sane request shape (method / Content-Type / body size), and rate-limit
//      per IP with a burst guard.
//   3. On every response: attach a strict, per-request nonce Content-Security-
//      Policy plus the shared security headers.
//
// This is defence-in-depth, NOT the authority. Money and fairness are decided
// server-side (Supabase security-definer RPCs + the game server); this layer
// only raises the cost of abuse. See SECURITY.md.
import { NextResponse } from 'next/server';

// ---------------------------------------------------------------------------
// 0. Config
// ---------------------------------------------------------------------------
const isProd = process.env.NODE_ENV === 'production';

// Common scanner / probe paths. Anything matching gets a flat 404 (never reveal
// whether the target exists). These are never legitimate app routes.
const SCANNER_PATHS = [
  /^\/\.(env|git|svn|hg|aws|ssh|htpasswd|DS_Store)/i,
  /^\/(wp-admin|wp-login|wp-content|wordpress|xmlrpc\.php)/i,
  /^\/(phpmyadmin|pma|adminer|\.well-known\/security\.txt\.bak)/i,
  /\/(config|backup|dump)\.(php|sql|bak|old|zip|tar|gz)$/i,
  /^\/(vendor\/phpunit|actuator|solr|jenkins)/i,
];

// User-Agent substrings that identify automated scraping / HTTP tooling. Applied
// ONLY to /api/* (never to page routes — search-engine and social crawlers must
// reach pages for SEO). Legitimate server-to-server callers self-identify with a
// secret header and are exempted below.
const BLOCKED_UA = [
  'curl/', 'wget/', 'python-requests', 'python-urllib', 'httpx', 'aiohttp',
  'scrapy', 'go-http-client', 'okhttp', 'java/', 'apache-httpclient',
  'libwww-perl', 'ruby', 'httpie', 'node-fetch', 'axios/', 'phantomjs',
  'headlesschrome', 'puppeteer', 'playwright', 'selenium', 'zgrab', 'masscan',
  'nikto', 'sqlmap', 'nmap', 'wpscan', 'dirbuster', 'gobuster',
];

// Headers a trusted automated caller may present to bypass UA blocking (validity
// is checked downstream in the route; presence alone lifts the browser-only UA gate).
const S2S_HEADERS = ['x-callback-secret', 'x-push-secret', 'x-admin-key'];

// Request-shape limits for mutating API calls.
const MAX_BODY_BYTES = 64 * 1024; // 64 KB — every legitimate JSON payload is tiny
const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Rate-limit tiers (fixed window + short burst window), keyed by IP.
const WINDOW_MS = 60_000;
const BURST_MS = 10_000;
const TIERS = {
  // Money / abuse-sensitive endpoints — tight.
  sensitive: { rpm: 30, burst: 12, test: (p) =>
    p.startsWith('/api/payments/deposit') || p.startsWith('/api/payments/withdraw') ||
    p.startsWith('/api/community/contribute') || p.startsWith('/api/tournaments/join') ||
    p.startsWith('/api/insurance') || p.startsWith('/api/referral') ||
    p.startsWith('/api/push/send') },
  // Operator webhook — must not be throttled into dropping settlements.
  webhook: { rpm: 600, burst: 120, test: (p) => p.startsWith('/api/payments/callback') },
  // Everything else under /api — generous read tier.
  api: { rpm: 120, burst: 40, test: (p) => p.startsWith('/api/') },
};

// ---------------------------------------------------------------------------
// 1. In-memory rate-limit store (per server instance).
//    Fine for a single self-hosted Node process. For a horizontally-scaled
//    deployment, back this with Redis/Upstash — documented in SECURITY.md.
// ---------------------------------------------------------------------------
const buckets = new Map(); // key -> { count, windowStart, burstCount, burstStart }
const MAX_KEYS = 20_000; // hard cap so a spray of IPs can't grow the map unbounded

function rateLimit(key, tier) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b) {
    if (buckets.size >= MAX_KEYS) evictExpired(now);
    b = { count: 0, windowStart: now, burstCount: 0, burstStart: now };
    buckets.set(key, b);
  }
  if (now - b.windowStart >= WINDOW_MS) { b.count = 0; b.windowStart = now; }
  if (now - b.burstStart >= BURST_MS) { b.burstCount = 0; b.burstStart = now; }
  b.count += 1;
  b.burstCount += 1;

  if (b.burstCount > tier.burst) {
    return { ok: false, retryAfter: Math.ceil((b.burstStart + BURST_MS - now) / 1000) };
  }
  if (b.count > tier.rpm) {
    return { ok: false, retryAfter: Math.ceil((b.windowStart + WINDOW_MS - now) / 1000) };
  }
  return { ok: true, remaining: Math.max(0, tier.rpm - b.count) };
}

function evictExpired(now) {
  for (const [k, b] of buckets) {
    if (now - b.windowStart >= WINDOW_MS && now - b.burstStart >= BURST_MS) buckets.delete(k);
  }
  // If still over cap (pathological), clear the oldest half.
  if (buckets.size >= MAX_KEYS) {
    let i = 0;
    const half = Math.floor(buckets.size / 2);
    for (const k of buckets.keys()) { buckets.delete(k); if (++i >= half) break; }
  }
}

function clientIp(req) {
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  return req.headers.get('x-real-ip') || req.ip || 'unknown';
}

// ---------------------------------------------------------------------------
// 2. Content-Security-Policy (per-request nonce).
// ---------------------------------------------------------------------------
function originOf(url) { try { const u = new URL(url); return `${u.protocol}//${u.host}`; } catch { return null; } }
function wsOf(url) {
  try { const u = new URL(url); return `${u.protocol === 'https:' ? 'wss:' : 'ws:'}//${u.host}`; } catch { return null; }
}

function connectSrc() {
  const out = new Set(["'self'"]); // geo is same-origin now — see app/api/geo/route.js
  for (const env of [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_GAME_URL, process.env.NEXT_PUBLIC_API_URL]) {
    if (!env) continue;
    const o = originOf(env); const w = wsOf(env);
    if (o) out.add(o);
    if (w) out.add(w);
  }
  if (!isProd) { out.add('ws:'); out.add('wss:'); out.add('http://localhost:*'); out.add('https:'); }
  return [...out].join(' ');
}

function buildCsp() {
  // ---------------------------------------------------------------------
  // DO NOT re-introduce a per-request nonce + 'strict-dynamic' here.
  //
  // Almost every page in this app is statically prerendered at build time
  // (`○ (Static)` in `next build` output: /, /play, /wallet, /auth, …). Next
  // can only stamp a per-request nonce into HTML it renders per request, so
  // static HTML ships with NO nonce attributes at all. Combined with
  // 'strict-dynamic' — which switches OFF host-based allowlisting, i.e.
  // neutralises 'self' — that blocked EVERY script on those pages in
  // production: the site loaded as dead HTML with zero JS. Verified against
  // a real production build.
  //
  // The choices were (a) force every route dynamic, paying SSR on each
  // request and losing static delivery, or (b) drop the nonce. We take (b):
  // this layer is defence-in-depth, not the authority (see SECURITY.md), and
  // 'self' still forbids loading script from any other origin. The two
  // directives that actually blunt injected-script attacks — `base-uri` and
  // `object-src` — stay locked below.
  //
  // NOTE: 'unsafe-inline' is IGNORED by browsers whenever a nonce or hash is
  // also present, which is precisely why no nonce may be emitted here.
  // ---------------------------------------------------------------------
  const script = isProd
    ? `'self' 'unsafe-inline'`
    : `'self' 'unsafe-eval' 'unsafe-inline'`;

  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    "form-action 'self'",
    `script-src ${script}`,
    // Inline styles: framer-motion + our token CSS inject them; nonces are
    // impractical for dynamically-set styles. Styles cannot exfiltrate or execute.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    `connect-src ${connectSrc()}`,
    "media-src 'self' blob: data:",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "child-src 'self' blob:",
  ];
  if (isProd) directives.push('upgrade-insecure-requests');
  return directives.join('; ');
}

// ---------------------------------------------------------------------------
// 3. Shared helpers
// ---------------------------------------------------------------------------
function applySecurityHeaders(res, csp) {
  res.headers.set('Content-Security-Policy', csp);
  res.headers.set('X-Content-Type-Options', 'nosniff');
  res.headers.set('X-Frame-Options', 'DENY');
  res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (isProd) res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  return res;
}

function deny(status, body, csp, extraHeaders) {
  const res = NextResponse.json(body, { status });
  applySecurityHeaders(res, csp);
  if (extraHeaders) for (const [k, v] of Object.entries(extraHeaders)) res.headers.set(k, v);
  return res;
}

// ---------------------------------------------------------------------------
// 4. Middleware entry
// ---------------------------------------------------------------------------
export function middleware(req) {
  const { pathname } = req.nextUrl;
  const csp = buildCsp();

  // 1) Scanner paths → opaque 404.
  if (SCANNER_PATHS.some((re) => re.test(pathname))) {
    return deny(404, { error: 'not_found' }, csp);
  }

  const isApi = pathname.startsWith('/api/');

  if (isApi) {
    const ua = (req.headers.get('user-agent') || '').toLowerCase();
    const isCallback = pathname.startsWith('/api/payments/callback');
    const hasS2S = S2S_HEADERS.some((h) => req.headers.get(h));

    // 2a) Bot / scraper UA gate (skip the operator webhook and self-identified S2S callers).
    if (!isCallback && !hasS2S) {
      if (!ua) return deny(403, { error: 'forbidden' }, csp);
      if (BLOCKED_UA.some((sig) => ua.includes(sig))) {
        return deny(403, { error: 'forbidden', reason: 'automated_client' }, csp);
      }
    }

    // 2b) Request-shape validation for mutating methods.
    if (MUTATING.has(req.method)) {
      const len = Number(req.headers.get('content-length') || 0);
      if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
        return deny(413, { error: 'payload_too_large' }, csp);
      }
      // Every first-party client sends application/json; the webhook parses raw
      // and verifies its own signature, so it is exempt from the type check.
      if (!isCallback) {
        const ct = (req.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('application/json')) {
          return deny(415, { error: 'unsupported_media_type' }, csp);
        }
      }
    }

    // 2c) Per-IP rate limit + burst guard.
    const tier = TIERS.sensitive.test(pathname) ? TIERS.sensitive
      : TIERS.webhook.test(pathname) ? TIERS.webhook
      : TIERS.api;
    const verdict = rateLimit(`${clientIp(req)}:${tier === TIERS.sensitive ? 's' : tier === TIERS.webhook ? 'w' : 'a'}`, tier);
    if (!verdict.ok) {
      return deny(429, { error: 'rate_limited', message: 'Trop de requêtes. Réessayez dans un instant.' }, csp, {
        'Retry-After': String(Math.max(1, verdict.retryAfter || 1)),
      });
    }
  }

  // 3) Pass through with the enforced CSP + shared security headers.
  return applySecurityHeaders(NextResponse.next(), csp);
}

// Run on everything except Next internals and static assets (which never need a
// nonce, rate limit, or bot check). Socket.IO (/socket.io) is served before Next.
export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico|sw\\.js|manifest\\.webmanifest|robots\\.txt|sitemap\\.xml|socket\\.io|.*\\.(?:png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|css|js|map)$).*)',
  ],
};
