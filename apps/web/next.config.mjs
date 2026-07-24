/** @type {import('next').NextConfig} */

// ---------------------------------------------------------------------------
// Static security headers.
// These are set here (not in middleware) so they cover EVERY response the Next
// request handler emits — HTML, JSON, static assets, error pages — regardless of
// whether middleware ran. The Content-Security-Policy is intentionally NOT here:
// it carries a per-request nonce and is emitted by middleware.js instead.
// ---------------------------------------------------------------------------
const SECURITY_HEADERS = [
  // Force HTTPS for two years, subdomains included, and allow HSTS preloading.
  // Ignored by browsers over http/localhost, so it is safe to send in dev too.
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  // Clickjacking: no framing at all (mirrors the CSP frame-ancestors 'none').
  { key: 'X-Frame-Options', value: 'DENY' },
  // Never let the browser MIME-sniff a response into an executable type.
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Leak only the origin cross-site; full path stays same-origin.
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Powerful features are off by default. The app uses none of these in the
  // browser (payments are server-to-server MoMo/Orange; geo is server-side IP).
  {
    key: 'Permissions-Policy',
    value:
      'accelerometer=(), autoplay=(self), browsing-topics=(), camera=(), display-capture=(), ' +
      'encrypted-media=(), fullscreen=(self), geolocation=(), gyroscope=(), interest-cohort=(), ' +
      'magnetometer=(), microphone=(), midi=(), payment=(), publickey-credentials-get=(), ' +
      'screen-wake-lock=(), sync-xhr=(self), usb=(), xr-spatial-tracking=()',
  },
  // Isolate this origin's agent cluster; harden the process boundary.
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  { key: 'Origin-Agent-Cluster', value: '?1' },
  // No Flash/PDF cross-domain policy files, no DNS prefetch side-channel.
  { key: 'X-Permitted-Cross-Domain-Policies', value: 'none' },
  { key: 'X-DNS-Prefetch-Control', value: 'off' },
];

const nextConfig = {
  reactStrictMode: true,

  // --- Do not ship source maps to the browser in production. ---------------
  // Client JS is always inspectable, but shipping maps would hand attackers the
  // original, un-minified source and comments for free. Keep this false.
  productionBrowserSourceMaps: false,

  // Don't advertise the framework.
  poweredByHeader: false,

  // Strip console.* from production bundles (keep error/warn) so nothing chatty
  // — internal ids, shapes, debug traces — leaks through the client console.
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : false,
  },

  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
