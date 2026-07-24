'use client';
// ============================================================================
// useScrollReveal / useScrollEffect — scroll utilities
// (AURUM cinematic foundation)
//
// The kit every scroll-narrative screen uses. Works WITH SmoothScroll but has no
// hard dependency on it — built on IntersectionObserver + rAF-throttled scroll
// math, so it behaves identically on native scroll and degrades cleanly under
// prefers-reduced-motion / SSR.
//
// TWO KINDS OF SCROLL WORK, AND THEY GET DIFFERENT TOOLS:
//
//   // 1) DISCRETE state — an element revealing once. React state is right here,
//   //    because it happens once and changes what is rendered.
//   const { ref, revealed } = useScrollReveal({ threshold: 0.2, once: true });
//   <div ref={ref} className={revealed ? 'is-in' : ''}>…</div>
//
//   // 2) CONTINUOUS values — parallax, progress rails, scrubbed scenes. These
//   //    must NEVER be React state (see the note on useScrollEffect below).
//   //    Subscribe once, write straight to the DOM:
//   const railRef = useRef(null);
//   useScrollEffect(() => {
//     railRef.current?.style.setProperty('--p', String(pageProgress()));
//   });
//
// Readers for use inside useScrollEffect: pageProgress() (whole document),
// elementProgress(el) (one element through the viewport), viewportProgress()
// (0..1 over the first viewport height — the usual hero-parallax driver).
//
// SmoothScroll also publishes whole-page progress as `--pp-scroll` on <html>,
// so a rail can often be pure CSS with no JS at all.
//
// Pair with the .pp-reveal utility classes in scroll-reveal.css.
// ============================================================================

import { useEffect, useRef, useState } from 'react';

const isBrowser = typeof window !== 'undefined';
const prefersReduced =
  isBrowser && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Reveal-on-enter. Adds `revealed=true` when the element crosses `threshold`.
 * @param {{threshold?:number, once?:boolean, rootMargin?:string}} [opts]
 */
export function useScrollReveal(opts = {}) {
  const { threshold = 0.15, once = true, rootMargin = '0px 0px -8% 0px' } = opts;
  const ref = useRef(null);
  // Reduced motion / SSR: show immediately, never hide content.
  const [revealed, setRevealed] = useState(prefersReduced);

  useEffect(() => {
    if (prefersReduced) {
      setRevealed(true);
      return;
    }
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setRevealed(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            setRevealed(true);
            if (once) io.unobserve(e.target);
          } else if (!once) {
            setRevealed(false);
          }
        });
      },
      { threshold, rootMargin }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [threshold, once, rootMargin]);

  return { ref, revealed };
}

export const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * THE RULE FOR CONTINUOUS SCROLL VALUES: never put one in React state.
 *
 * These hooks used to be `useScrollProgress` / `usePageProgress`, which called
 * setState on every animation frame while the wheel moved. A 0..1 float that
 * changes 60 times a second is 60 React renders a second — and it re-rendered
 * whole page trees (the fairness verifier, the pinned Ascent scene, the site
 * chrome) purely to move a gold bar a few pixels, on the same main thread the
 * WebGL tower needs. Measured: ~1 React commit per frame on EVERY route.
 *
 * A scroll-driven visual is a *presentation* value, so it belongs in the DOM,
 * not in the component tree. `useScrollEffect` gives you one rAF-throttled,
 * passive scroll+resize subscription that runs your callback with zero React
 * state; you write CSS custom properties or transforms straight onto ref'd
 * elements. Renders stay for things that actually change identity — a discrete
 * step index, a reveal flipping on — never for the continuous value itself.
 *
 *   const railRef = useRef(null);
 *   useScrollEffect(() => {
 *     railRef.current?.style.setProperty('--p', String(pageProgress()));
 *   });
 */
export function useScrollEffect(fn, deps = []) {
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!isBrowser) return undefined;
    let ticking = false;
    let raf = 0;
    const run = () => {
      ticking = false;
      fnRef.current();
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        raf = requestAnimationFrame(run);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    run();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Whole-page scroll progress (0..1), read on demand. Call inside useScrollEffect. */
export function pageProgress() {
  if (!isBrowser) return 0;
  const h = document.documentElement;
  const max = h.scrollHeight - h.clientHeight;
  return max > 0 ? clamp01(h.scrollTop / max) : 0;
}

/**
 * How far an element has travelled through the viewport, 0..1.
 * 0 = its top is at the viewport bottom (entering); 1 = its bottom has passed
 * the viewport top (fully left). Call inside useScrollEffect.
 */
export function elementProgress(el) {
  if (!el || !isBrowser) return 0;
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const total = rect.height + vh;
  return total > 0 ? clamp01((vh - rect.top) / total) : 0;
}

/**
 * Viewport-scroll 0..1 over a single viewport height — the usual hero-parallax
 * driver. Call inside useScrollEffect.
 */
export function viewportProgress() {
  if (!isBrowser) return 0;
  return clamp01((window.scrollY || 0) / (window.innerHeight || 800));
}

export default useScrollReveal;
