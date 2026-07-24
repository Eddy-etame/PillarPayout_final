// /api/geo — same-origin country lookup for lib/locale.js.
//
// Replaces a client-side fetch to the third-party ipapi.co. That call was a
// liability on three counts:
//   1. It is cross-origin. When ipapi.co rate-limits a caller (it is keyless and
//      free) it answers WITHOUT CORS headers, so the browser logs a red console
//      error on every page load even though lib/locale.js swallows the rejection.
//   2. It is a blocking third-party RTT on first paint, from Cameroon, on the
//      exact slow connections this app is built for.
//   3. It is a hard dependency on someone else's uptime for a cosmetic default.
//
// Every CDN / proxy we deploy behind already resolves the country for free, so
// we just read it off the request. No outbound network call, no key, no CORS.
import { NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Country headers, in order of trust, as set by the platforms we run behind.
const COUNTRY_HEADERS = [
  'cf-ipcountry',            // Cloudflare
  'x-vercel-ip-country',     // Vercel
  'x-render-ip-country',     // Render
  'x-appengine-country',     // Google
  'x-country-code',          // generic proxies
];

export function GET(request) {
  let country = null;
  for (const h of COUNTRY_HEADERS) {
    const v = (request.headers.get(h) || '').trim().toUpperCase();
    // 'XX' and 'T1' are the documented "unknown / Tor" sentinels.
    if (/^[A-Z]{2}$/.test(v) && v !== 'XX' && v !== 'T1') { country = v; break; }
  }

  // `country: null` is a valid answer — the client then keeps its Accept-Language
  // guess. This must never be an error response: a non-2xx would put a red entry
  // back in the console, which is the whole thing we are removing.
  return NextResponse.json(
    { country },
    { headers: { 'Cache-Control': 'private, max-age=3600' } }
  );
}
