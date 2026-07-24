// analytics.js — tiny, dependency-free client analytics sink.
//
//   import { track } from '@/lib/analytics';
//   track('ab_default_bet', { variant: 'A', currency: 'XAF' });
//
// Fans out to whatever is present without hard-depending on any of them:
//   • window.dataLayer  (Google Tag Manager)
//   • window.gtag       (GA4 / gtag.js)
//   • a 'pp:analytics' DOM CustomEvent (so anything else can subscribe)
// No-ops safely on the server and when no analytics tool is loaded. Never throws
// — instrumentation must not be able to break the app.
export function track(event, props = {}) {
  if (typeof window === 'undefined' || !event) return;
  try {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event, ...props });
    if (typeof window.gtag === 'function') window.gtag('event', event, props);
    window.dispatchEvent(new CustomEvent('pp:analytics', { detail: { event, props } }));
  } catch {
    /* analytics is best-effort — swallow everything */
  }
}

export default { track };
