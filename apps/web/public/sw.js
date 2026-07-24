/* PillarPayout service worker — offline shell + web push.
 *
 * Design rules (learned the hard way — v1 made the INSTALLED PWA slower than
 * the browser, measured at 7.0s load / 6fps vs 4.6s / 29fps):
 *
 *   1. DEV IS PASS-THROUGH. On localhost the worker installs (so push/install
 *      flows stay testable) but caches NOTHING and intercepts NOTHING. Next's
 *      dev chunks are served at STABLE urls (`/_next/static/chunks/app/page.js`)
 *      with changing content, so any cache there serves stale JS forever.
 *   2. HASHED ASSETS ARE CACHE-FIRST, NEVER REVALIDATED. `/_next/static/**` in a
 *      production build is content-hashed: the url IS the version. v1 used
 *      stale-while-revalidate, which re-downloaded every chunk on every load —
 *      double the network of a plain browser tab, forever.
 *   3. THE RESPONSE IS NEVER BLOCKED ON A CACHE WRITE. v1 did `res.clone()` then
 *      `cache.put()` inline, which tees a multi-MB body through the SW thread
 *      before the page sees it. All writes now go through `event.waitUntil`.
 *   4. GAME ROUTES NEVER SERVE STALE HTML. A cached `/play` document would show
 *      a dead round, a stale balance, or a stale CSP nonce. Money routes are
 *      network-only with a static offline card as the only fallback.
 *   5. NOTHING DYNAMIC IS CACHED: no /api, no RSC payloads, no _next/data, no
 *      hot-updates, no cross-origin (Supabase / the game socket).
 *   6. NAVIGATION PRELOAD IS ON. This is the big one for the INSTALLED PWA. A
 *      controlled navigation cannot hit the network until the service worker
 *      has booted — and in a standalone PWA window the worker is almost always
 *      cold, so every launch paid ~150-400ms of SW startup BEFORE the request
 *      for the HTML was even sent. A browser tab, with a warm worker from the
 *      previous page, never paid it. That asymmetry is exactly "the installed
 *      app feels slower than the browser". `navigationPreload` tells the
 *      browser to fire the navigation request in parallel with SW boot, so the
 *      bytes are already in flight by the time our fetch handler runs.
 *   7. THE ASSET CACHE IS BOUNDED. Unbounded Cache Storage makes every
 *      `caches.match` slower on the low-end Android install base, so old
 *      entries are trimmed on activate.
 *
 * Bump CACHE_VERSION on any change to force clients onto the new shell.
 */
const CACHE_VERSION = 'pp-v3';
const SHELL_CACHE = `${CACHE_VERSION}-shell`;
const ASSET_CACHE = `${CACHE_VERSION}-assets`;

// Development origins: the worker is inert here (see rule 1).
const DEV_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '0.0.0.0']);
const IS_DEV = DEV_HOSTS.has(self.location.hostname);

// Routes whose HTML must NEVER be served from cache — live money / live round.
// Matched as prefixes.
const NEVER_STALE_ROUTES = ['/play', '/wallet', '/admin', '/profile', '/auth'];

// Anything bigger than this is streamed straight through and never stored. Keeps
// Cache Storage small (fast lookups) on the low-end Android install base.
const MAX_CACHEABLE_BYTES = 2 * 1024 * 1024;

// Hard ceiling on entries kept in the asset cache. Each deploy mints a fresh set
// of content-hashed chunk urls; without a cap the cache grows forever and every
// lookup walks a longer index. Oldest-inserted entries go first (Cache Storage
// preserves insertion order in `keys()`).
const MAX_ASSET_ENTRIES = 160;

// Minimal offline shell. Deliberately TINY: v1 precached 2.4 MB of oversized
// brand PNGs here, which the installed PWA paid for on first launch.
const SHELL_URLS = ['/offline.html', '/manifest.webmanifest'];

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

self.addEventListener('install', (event) => {
  self.skipWaiting();
  if (IS_DEV) return;
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      // addAll is atomic; if one URL 404s the whole install fails. Add
      // individually so a single missing asset never blocks activation.
      .then((cache) => Promise.all(SHELL_URLS.map((u) => cache.add(u).catch(() => null))))
  );
});

/** Drop the oldest entries once the asset cache passes its ceiling (rule 7). */
async function trimAssetCache() {
  try {
    const cache = await caches.open(ASSET_CACHE);
    const keys = await cache.keys();
    const excess = keys.length - MAX_ASSET_ENTRIES;
    if (excess > 0) await Promise.all(keys.slice(0, excess).map((k) => cache.delete(k)));
  } catch {
    /* cache trimming is best-effort */
  }
}

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Rule 6: ask the browser to race the navigation request against SW
      // startup. Must be enabled here — it is a property of the registration,
      // not of an individual fetch. Older Safari has no navigationPreload.
      if (!IS_DEV && self.registration.navigationPreload) {
        await self.registration.navigationPreload.enable().catch(() => {});
      }

      const keys = await caches.keys();
      await Promise.all(
        keys
          // In dev, drop EVERY pillarpayout cache — including this version's —
          // so a developer who previously ran v1 stops being served stale
          // chunks the moment they load the new worker.
          .filter((k) => (IS_DEV ? true : !k.startsWith(CACHE_VERSION)))
          .map((k) => caches.delete(k))
      );

      if (!IS_DEV) await trimAssetCache();
      await self.clients.claim();
    })()
  );
});

// Allow the page to trigger an immediate activation after an update.
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

// ---------------------------------------------------------------------------
// Fetch strategy
// ---------------------------------------------------------------------------

/** Content-hashed build output: the url is the version, so cache-first forever. */
function isImmutable(url) {
  // `?v=<timestamp>` is Next's DEV cache-buster — a stable path with changing
  // content. Never treat those as immutable.
  if (url.search) return false;
  return /^\/_next\/static\//.test(url.pathname);
}

/** Static files we ship in /public — versioned by content only on deploy. */
function isPublicAsset(url) {
  return /\.(?:css|png|jpg|jpeg|webp|avif|svg|gif|ico|woff2?|ttf|otf|webmanifest)$/i.test(
    url.pathname
  );
}

/** Requests that must always be live. */
function isNeverCacheable(request, url) {
  return (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/_next/data/') ||
    url.pathname.startsWith('/_next/webpack-hmr') ||
    /hot-update/.test(url.pathname) ||
    // React Server Component payloads — a stale one desynchronises the router.
    url.searchParams.has('_rsc') ||
    request.headers.get('RSC') === '1' ||
    (request.headers.get('Accept') || '').includes('text/x-component')
  );
}

function isNeverStaleRoute(pathname) {
  return NEVER_STALE_ROUTES.some((p) => pathname === p || pathname.startsWith(p + '/'));
}

/** Only store complete, same-origin, non-opaque, sanely-sized successes. */
function isStorable(res) {
  if (!res || !res.ok || res.status !== 200 || res.type === 'opaque') return false;
  if ((res.headers.get('Cache-Control') || '').includes('no-store')) return false;
  const len = Number(res.headers.get('Content-Length') || 0);
  if (len > MAX_CACHEABLE_BYTES) return false;
  return true;
}

/** Cache write that never blocks the response the page is waiting on. */
function putLater(event, cacheName, request, response) {
  if (!isStorable(response)) return;
  const copy = response.clone();
  event.waitUntil(
    caches
      .open(cacheName)
      .then((c) => c.put(request, copy))
      .catch(() => {})
  );
}

self.addEventListener('fetch', (event) => {
  // Rule 1: in dev the worker is a no-op. Not calling respondWith lets the
  // request go straight to the network with zero SW overhead.
  if (IS_DEV) return;

  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return; // never touch Supabase / third-party
  if (isNeverCacheable(request, url)) return;

  // --- Navigations ---------------------------------------------------------
  if (request.mode === 'navigate') {
    const neverStale = isNeverStaleRoute(url.pathname);
    event.respondWith(
      (async () => {
        try {
          // Rule 6: the browser already started this request while we were
          // booting. Taking the preloaded response removes the entire service
          // worker startup cost from the critical path — the single reason the
          // installed PWA launched slower than a browser tab. If preload is
          // unsupported (Safari) or disabled, preloadResponse resolves
          // undefined and we fall back to a normal fetch.
          const res = (await event.preloadResponse) || (await fetch(request));

          // Rule 4: only the marketing shell ("/") is ever stored, and only
          // under its own key. v1 wrote EVERY navigation to the "/" key, so
          // visiting /play replaced the landing shell with game HTML.
          if (!neverStale && url.pathname === '/') {
            putLater(event, SHELL_CACHE, '/', res);
          }
          return res;
        } catch {
          if (!neverStale) {
            const cached = await caches.match('/');
            if (cached) return cached;
          }
          return (
            (await caches.match('/offline.html')) ||
            new Response('<h1>Hors ligne</h1>', {
              status: 503,
              headers: { 'Content-Type': 'text/html; charset=utf-8' },
            })
          );
        }
      })()
    );
    return;
  }

  // --- Immutable build output: cache-first, no revalidation (rule 2) --------
  if (isImmutable(url)) {
    event.respondWith(
      caches.match(request, { cacheName: ASSET_CACHE }).then(
        (cached) =>
          cached ||
          fetch(request).then((res) => {
            putLater(event, ASSET_CACHE, request, res);
            return res;
          })
      )
    );
    return;
  }

  // --- /public assets: stale-while-revalidate, write off the critical path --
  if (isPublicAsset(url)) {
    event.respondWith(
      caches.match(request, { cacheName: ASSET_CACHE }).then((cached) => {
        if (cached) {
          // Refresh in the background; the page already has its bytes.
          event.waitUntil(
            fetch(request)
              .then((res) => {
                if (!isStorable(res)) return;
                return caches.open(ASSET_CACHE).then((c) => c.put(request, res));
              })
              .catch(() => {})
          );
          return cached;
        }
        return fetch(request).then((res) => {
          putLater(event, ASSET_CACHE, request, res);
          return res;
        });
      })
    );
  }
  // Everything else: fall through to the network untouched.
});

// --- Web Push ------------------------------------------------------------
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (_) {
    data = { body: event.data && event.data.text ? event.data.text() : '' };
  }

  const title = data.title || 'PillarPayout';
  const options = {
    body: data.body || 'Un nouveau tour vous attend. Vérifiez, jouez, encaissez.',
    icon: data.icon || '/icons/icon-192.png',
    badge: data.badge || '/icons/icon-192.png',
    tag: data.tag || 'pillarpayout',
    renotify: Boolean(data.tag),
    vibrate: [40, 30, 40],
    data: { url: data.url || '/', ...(data.data || {}) },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.url) || '/';
  const targetUrl = new URL(target, self.location.origin).href;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        // Focus an already-open PillarPayout tab if we have one.
        if (client.url.startsWith(self.location.origin) && 'focus' in client) {
          client.focus();
          if ('navigate' in client && client.url !== targetUrl) client.navigate(targetUrl).catch(() => {});
          return;
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(targetUrl);
    })
  );
});
