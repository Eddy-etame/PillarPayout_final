'use client';
// ============================================================================
// SmoothScroll — Lenis provider (AURUM cinematic foundation)
//
// Wraps the app in inertial smooth scrolling and exposes a shared Lenis
// instance + a live 0..1 page scroll-progress value via context. This is the
// backbone every scroll-jacked / scroll-narrative screen rides on.
//
//   // in a layout/providers tree:
//   <SmoothScroll>{children}</SmoothScroll>
//
//   // anywhere below it:
//   import { useLenis, useScrollContext } from '@/components/SmoothScroll';
//   const lenis = useLenis();                 // raw instance: lenis.scrollTo(el)
//   const { progress } = useScrollContext();  // whole-page progress 0..1
//
// ADAPTIVE: on low-tier devices or when prefers-reduced-motion is set, Lenis is
// NOT started — native scrolling is used instead (zero jank on weak Android),
// while the context still reports real scroll progress so reveals keep working.
// The /play immersive route opts out entirely (it owns its own viewport).
// ============================================================================

import { createContext, useContext, useEffect, useMemo, useRef, useCallback } from 'react';
import { usePathname } from 'next/navigation';
import { useDeviceTier } from '@/hooks/useDeviceTier';
import './scroll-reveal.css';

const ScrollContext = createContext({
  lenisRef: { current: null },
  getProgress: () => 0,
  scrollTo: () => {},
});

export function useScrollContext() {
  return useContext(ScrollContext);
}
export function useLenis() {
  return useContext(ScrollContext).lenisRef.current;
}

// Routes that manage their own scroll/viewport — never wrap them in Lenis.
const BARE_PREFIXES = ['/play'];

export default function SmoothScroll({ children }) {
  const pathname = usePathname() || '/';
  const { isLow, reducedMotion, ready } = useDeviceTier();
  const progressRef = useRef(0);
  const lenisRef = useRef(null);
  const rafRef = useRef(0);

  const bare = BARE_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));
  // Inertial (Lenis) scroll is DISABLED by default.
  //
  // It interpolates every wheel event toward a target, which is *by design* a
  // delay between your input and the page moving. Stacked on a full-viewport
  // WebGL canvas it reads as "laggy scrolling" — exactly the complaint. Native
  // scroll is frame-perfect, costs no JS per frame, and frees the main thread
  // for the 3D. Scroll progress below still works natively, so every reveal /
  // Ascent effect is unaffected. Flip to `true` only if profiling says it's free.
  const WANT_INERTIAL_SCROLL = false;
  const enableLenis = WANT_INERTIAL_SCROLL && ready && !bare && !isLow && !reducedMotion;

  // Publish page progress WITHOUT React state.
  //
  // This used to be `setProgress(...)` on every scroll event — un-throttled, on
  // a provider that wraps every single route. That was one React commit per
  // scroll frame site-wide (measured: ~1.0 commits/frame on /legal, a page with
  // no animation at all) to maintain a number that, as it turns out, NOTHING
  // reads. Now it lands in a ref plus a `--pp-scroll` custom property on <html>,
  // so any bar or rail can be driven from pure CSS for free.
  useEffect(() => {
    let ticking = false;
    let raf = 0;
    const publish = () => {
      ticking = false;
      const h = document.documentElement;
      const max = h.scrollHeight - h.clientHeight;
      const p = max > 0 ? Math.min(1, Math.max(0, h.scrollTop / max)) : 0;
      progressRef.current = p;
      h.style.setProperty('--pp-scroll', String(p));
    };
    const onScroll = () => {
      if (!ticking) {
        ticking = true;
        raf = requestAnimationFrame(publish);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    publish();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [pathname]);

  useEffect(() => {
    if (!enableLenis) {
      lenisRef.current = null;
      return undefined;
    }
    let cancelled = false;
    // Loaded on demand: with inertial scroll off (the default) Lenis must not
    // sit in the shared bundle that every route downloads and parses.
    import('lenis').then(({ default: Lenis }) => {
      if (cancelled) return;
      const lenis = new Lenis({
        duration: 1.1,
        easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)), // expo-out
        smoothWheel: true,
        wheelMultiplier: 1,
        touchMultiplier: 1.6,
        lerp: 0.1,
      });
      lenisRef.current = lenis;
      const raf = (time) => {
        lenis.raf(time);
        rafRef.current = requestAnimationFrame(raf);
      };
      rafRef.current = requestAnimationFrame(raf);
    });

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      lenisRef.current?.destroy();
      lenisRef.current = null;
    };
  }, [enableLenis, pathname]);

  // Reset to top on route change (Lenis + native both).
  useEffect(() => {
    if (lenisRef.current) lenisRef.current.scrollTo(0, { immediate: true });
    else if (typeof window !== 'undefined') window.scrollTo(0, 0);
  }, [pathname]);

  const scrollTo = useCallback((target, opts) => {
    if (lenisRef.current) lenisRef.current.scrollTo(target, opts);
    else if (typeof target === 'number') window.scrollTo({ top: target, behavior: 'smooth' });
    else if (target?.getBoundingClientRect) {
      window.scrollTo({ top: window.scrollY + target.getBoundingClientRect().top, behavior: 'smooth' });
    }
  }, []);

  // Stable value: the provider must never hand consumers a new object on scroll,
  // or every consumer re-renders and we are back where we started.
  const ctx = useMemo(
    () => ({ lenisRef, getProgress: () => progressRef.current, scrollTo }),
    [scrollTo]
  );

  return <ScrollContext.Provider value={ctx}>{children}</ScrollContext.Provider>;
}
