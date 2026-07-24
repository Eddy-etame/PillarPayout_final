'use client';
// Registers the PillarPayout service worker (/sw.js) once, at scope '/'.
// Renders nothing. Mounted globally in the root layout so the PWA works on every route.
import { useEffect } from 'react';

export default function RegisterSW() {
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;

    let cancelled = false;
    let onVisible = null;

    const register = () => {
      if (cancelled) return;
      navigator.serviceWorker
        .register('/sw.js', {
          scope: '/',
          // Fetch /sw.js itself straight from the network, never from the HTTP
          // cache. Without this the browser may serve a cached sw.js for up to
          // 24h, pinning users to an old worker — which is how a bad cache
          // strategy survives the deploy that fixed it.
          updateViaCache: 'none',
        })
        .then((reg) => {
          // If an updated worker is waiting, activate it on next load.
          reg.addEventListener?.('updatefound', () => {
            const sw = reg.installing;
            if (!sw) return;
            sw.addEventListener('statechange', () => {
              if (sw.state === 'installed' && navigator.serviceWorker.controller) {
                reg.waiting?.postMessage('SKIP_WAITING');
              }
            });
          });

          // An INSTALLED PWA window can stay open for days and never re-request
          // /sw.js, so it would keep running an outdated worker (and its cache)
          // long after a deploy. Re-check when the app comes back to the
          // foreground, throttled to once an hour so it costs nothing.
          let lastCheck = Date.now();
          onVisible = () => {
            if (document.visibilityState !== 'visible') return;
            if (Date.now() - lastCheck < 60 * 60 * 1000) return;
            lastCheck = Date.now();
            reg.update?.().catch(() => {});
          };
          document.addEventListener('visibilitychange', onVisible);
        })
        .catch(() => {
          /* SW registration is best-effort; the app works without it. */
        });
    };

    // Register after load so it never competes with first paint on low-end phones.
    if (document.readyState === 'complete') register();
    else window.addEventListener('load', register, { once: true });

    return () => {
      cancelled = true;
      window.removeEventListener('load', register);
      if (onVisible) document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  return null;
}
