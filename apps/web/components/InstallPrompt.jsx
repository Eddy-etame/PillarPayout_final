'use client';
// ============================================================================
// AURUM install prompt — a docked bar that is NEVER allowed to sit on a CTA.
//
// THE DEFECT THIS FIXES. This bar used to appear the instant Chrome fired
// `beforeinstallprompt` — i.e. within a second of first paint, before the
// visitor had read a word — and it is `position: fixed` at the bottom of a
// 844px phone. On the landing's base act that put it straight over the
// "Comment ça marche" button and the MONTER cue; at the summit it covered the
// "ENTRER →" that the entire scroll exists to deliver. A player literally
// could not press the main button. On a 390px budget Android — 90% of this
// market — that is not a polish bug, it is a broken funnel.
//
// Three rules now govern it, in this order:
//
//   1. EARNED, NOT INSTANT. It waits for engagement: either you have scrolled
//      past the hero (one full viewport) or you have been on the page 20s.
//      Nobody is asked to install something they have not looked at yet.
//
//   2. NEVER ON A CTA. An IntersectionObserver whose root is shrunk to the
//      bottom BAND of the viewport (negative top rootMargin) watches every
//      button/link on the page. The moment any of them enters the strip this
//      bar occupies, the bar slides out of the way — and slides back when the
//      strip is clear. This is geometry, not a hard-coded list of pages, so it
//      keeps holding as the landing changes. `[data-install-guard]` opts extra
//      elements in (the climb cue, the footer's own install card).
//      Zero per-frame cost: the observer only fires when something crosses.
//
//   3. DISMISSIBLE AND REMEMBERED. ✕ snoozes it for 14 days in localStorage,
//      and it never returns in the same session.
//
// Hides permanently once installed or running standalone.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';

const SNOOZE_KEY = 'pp:install-dismissed';
const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

// Engagement gate — whichever lands first.
const DWELL_MS = 20000;      // 20s on the page …
const SCROLL_FACTOR = 1.0;   // … or one full viewport of scrolling.

// Everything that must never be covered. `.pp-btn` is the shared button class
// (every CTA on the site carries it); `[data-install-guard]` is the manual
// opt-in for non-button affordances.
const GUARD_SEL = 'a.pp-btn, button.pp-btn, [data-install-guard]';

// Height of the viewport strip this bar owns, safe-area included. The observer
// root is shrunk to exactly this strip, so "does a CTA collide with the bar"
// becomes a single geometric test the browser performs for us.
const BAND = 116;

// The DOM is not static (client-side route changes, live data re-renders), so
// the guard list is topped up on a slow tick while the bar is on screen. This
// is deliberately NOT a MutationObserver: the landing's scroll engine rewrites
// text nodes every frame, which would fire a subtree observer 60x a second.
const RESCAN_MS = 2000;

function snoozed() {
  try {
    const ts = Number(localStorage.getItem(SNOOZE_KEY) || 0);
    return ts && Date.now() - ts < SNOOZE_MS;
  } catch (_) {
    return false;
  }
}

export default function InstallPrompt() {
  const [deferred, setDeferred] = useState(null);
  const [engaged, setEngaged] = useState(false);
  const [gone, setGone] = useState(false);
  // Starts BLOCKED. The bar renders parked off the bottom edge and only slides
  // in once the observer has confirmed the strip is clear — so it can never
  // flash over a CTA for the frame before the first callback lands.
  const [blocked, setBlocked] = useState(true);
  const [busy, setBusy] = useState(false);
  const barRef = useRef(null);

  // ── the native event ────────────────────────────────────────────────────
  useEffect(() => {
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    if (standalone || snoozed()) {
      setGone(true);
      return undefined;
    }

    const onPrompt = (e) => {
      e.preventDefault(); // stop Chrome's default mini-infobar
      setDeferred(e);
    };
    const onInstalled = () => {
      setGone(true);
      setDeferred(null);
    };

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  // ── (1) the engagement gate ─────────────────────────────────────────────
  // Runs independently of the native event so the 20s clock is already warm by
  // the time Chrome decides the site is installable.
  useEffect(() => {
    if (gone || engaged) return undefined;
    const check = () => {
      if ((window.scrollY || 0) > (window.innerHeight || 800) * SCROLL_FACTOR) setEngaged(true);
    };
    const timer = setTimeout(() => setEngaged(true), DWELL_MS);
    window.addEventListener('scroll', check, { passive: true });
    check(); // deep-link / restored scroll position counts as engaged
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', check);
    };
  }, [gone, engaged]);

  const visible = !!deferred && engaged && !gone;

  // ── (2) the CTA collision guard ─────────────────────────────────────────
  useEffect(() => {
    if (!visible) return undefined;

    const observed = new Set();
    const hits = new Set();
    let io = null;

    const scan = () => {
      if (!io) return;
      const bar = barRef.current;
      const nodes = document.querySelectorAll(GUARD_SEL);
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        // never guard against the bar's own Install button
        if (observed.has(el) || (bar && bar.contains(el))) continue;
        observed.add(el);
        io.observe(el);
      }
      // A page with no buttons at all would otherwise leave the bar parked
      // off-screen forever waiting for a callback that never comes.
      if (!observed.size) setBlocked(false);
    };

    const build = () => {
      io?.disconnect();
      observed.clear();
      hits.clear();
      const vh = window.innerHeight || 800;
      io = new IntersectionObserver(
        (entries) => {
          for (const en of entries) {
            if (en.isIntersecting) hits.add(en.target);
            else hits.delete(en.target);
          }
          setBlocked(hits.size > 0);
        },
        // Shrink the root to the bottom BAND only: anything reported as
        // intersecting is, by definition, under this bar.
        { root: null, rootMargin: `-${Math.max(0, vh - BAND)}px 0px 0px 0px`, threshold: 0 }
      );
      scan();
    };

    build();
    const tick = setInterval(scan, RESCAN_MS);
    let rt = 0;
    const onResize = () => {
      clearTimeout(rt);
      rt = setTimeout(build, 200); // the band moves with the URL bar
    };
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('orientationchange', onResize, { passive: true });

    return () => {
      clearInterval(tick);
      clearTimeout(rt);
      io?.disconnect();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };
  }, [visible]);

  const install = useCallback(async () => {
    if (!deferred) return;
    setBusy(true);
    try {
      deferred.prompt();
      await deferred.userChoice;
    } catch (_) {
      /* user dismissed the native sheet */
    } finally {
      setBusy(false);
      setGone(true);
      setDeferred(null);
    }
  }, [deferred]);

  // ── (3) dismissal, remembered ───────────────────────────────────────────
  const dismiss = useCallback(() => {
    try {
      localStorage.setItem(SNOOZE_KEY, String(Date.now()));
    } catch (_) {
      /* ignore */
    }
    setGone(true);
  }, []);

  if (!visible) return null;

  return (
    <div
      ref={barRef}
      className="pp-install"
      data-blocked={blocked ? 'true' : undefined}
      role="dialog"
      aria-live="polite"
      aria-hidden={blocked ? 'true' : undefined}
      aria-label="Installer PillarPayout"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="pp-install__mark" src="/brand/icon-transparent-w96.png" alt="" width={40} height={40} />
      <div className="pp-install__copy">
        <strong className="pp-install__title">Installer PillarPayout</strong>
        <span className="pp-install__sub">Accès instantané, plein écran, hors-ligne.</span>
      </div>
      <div className="pp-install__actions">
        <Button size="sm" variant="gold" onClick={install} loading={busy} tabIndex={blocked ? -1 : undefined}>
          Installer
        </Button>
        <button
          type="button"
          className="pp-install__x"
          onClick={dismiss}
          tabIndex={blocked ? -1 : undefined}
          aria-label="Plus tard"
        >
          ✕
        </button>
      </div>

      <style jsx>{`
        .pp-install {
          position: fixed;
          left: 50%;
          bottom: calc(env(safe-area-inset-bottom, 0px) + 14px);
          transform: translateX(-50%);
          z-index: 110;
          display: flex;
          align-items: center;
          gap: 14px;
          width: min(440px, calc(100vw - 24px));
          padding: 12px 14px;
          border-radius: var(--pp-r-lg, 18px);
          border: 1px solid var(--pp-line, #242a3b);
          /* Solid translucent fill — this bar is position:fixed above the
             landing's full-viewport WebGL canvas, and a backdrop-filter there
             re-blurs live GPU output every single frame (compositing cliff). */
          background: rgba(18, 20, 29, 0.97);
          box-shadow: var(--pp-shadow-2, 0 18px 44px rgba(0, 0, 0, 0.5)),
            0 0 44px rgba(255, 176, 32, 0.14);
          color: var(--pp-text, #e8eaf2);
          animation: pp-install-in 0.32s cubic-bezier(0.16, 1, 0.3, 1) both;
          transition: transform 0.26s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.2s ease;
        }
        /* A CTA is inside the strip this bar owns → get out of the way. Parked
           BELOW the fold (not merely faded) so it cannot intercept the tap
           either. pointer-events alone would still leave it covering the CTA. */
        .pp-install[data-blocked='true'] {
          animation: none;
          transform: translate(-50%, calc(100% + env(safe-area-inset-bottom, 0px) + 22px));
          opacity: 0;
          pointer-events: none;
        }
        .pp-install::before {
          content: '';
          position: absolute;
          inset: 0;
          border-radius: inherit;
          padding: 1px;
          background: linear-gradient(180deg, rgba(255, 210, 90, 0.5), rgba(255, 122, 24, 0));
          -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
          -webkit-mask-composite: xor;
          mask-composite: exclude;
          pointer-events: none;
        }
        .pp-install__mark {
          flex: 0 0 auto;
          display: block;
          object-fit: contain;
          filter: drop-shadow(0 0 12px rgba(255, 176, 32, 0.35));
        }
        .pp-install__copy {
          flex: 1;
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .pp-install__title {
          font-family: var(--pp-font-display, 'Space Grotesk', sans-serif);
          font-weight: 600;
          font-size: 15px;
          line-height: 1.2;
          letter-spacing: -0.01em;
        }
        .pp-install__sub {
          font-size: 12.5px;
          color: var(--pp-text-muted, #9ba0b3);
          line-height: 1.25;
        }
        .pp-install__actions {
          flex: 0 0 auto;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .pp-install__x {
          width: 34px;
          height: 34px;
          border-radius: var(--pp-r-pill, 999px);
          border: 1px solid var(--pp-line, #242a3b);
          background: transparent;
          color: var(--pp-text-dim, #626983);
          font-size: 14px;
          line-height: 1;
          cursor: pointer;
          transition: color 0.14s ease, border-color 0.14s ease;
        }
        .pp-install__x:hover {
          color: var(--pp-text, #e8eaf2);
          border-color: var(--pp-text-dim, #626983);
        }
        /* PHONES. Two lines of 12.5px copy plus a 40px mark plus two controls
           does not fit 390px without wrapping into a three-line slab, and the
           taller the bar the more of the page it hides. So the sub-line goes to
           a single clipped line and the whole bar loses ~14px of height. */
        @media (max-width: 480px) {
          .pp-install {
            gap: 10px;
            padding: 10px 11px;
            width: calc(100vw - 20px);
            border-radius: 16px;
          }
          .pp-install__mark {
            width: 34px;
            height: 34px;
          }
          .pp-install__title {
            font-size: 14px;
          }
          .pp-install__sub {
            font-size: 11.5px;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
          }
          .pp-install__actions {
            gap: 4px;
          }
        }
        /* Measured at 360px: "Installer PillarPayout" alone wraps to two lines,
           so WITH the sub-line the bar became a three-line slab eating ~120px
           of an 844px screen. Below 400 the sub goes and the title keeps its
           two lines — a shorter bar, nothing truncated, the offer still plain. */
        @media (max-width: 400px) {
          .pp-install__sub {
            display: none;
          }
          .pp-install__title {
            line-height: 1.25;
          }
        }
        @keyframes pp-install-in {
          from {
            transform: translate(-50%, 14px);
            opacity: 0;
          }
          to {
            transform: translate(-50%, 0);
            opacity: 1;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .pp-install {
            animation: none;
            transition: none;
          }
        }
      `}</style>
    </div>
  );
}
