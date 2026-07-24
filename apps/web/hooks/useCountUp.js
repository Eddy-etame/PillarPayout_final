'use client';
// ============================================================================
// useCountUp / useBarFill — number + bar animation primitives (AURUM motion)
//
// Small, adaptive, reduced-motion-aware helpers layered ON TOP of the
// Foundation's useScrollReveal. They never fight the WebGL / Lenis layer:
// pure rAF, opacity/transform/width only, and they collapse to the final
// value instantly when the OS asks for reduced motion.
//
//   const n = useCountUp(value, { active, duration });   // eased number
//   const { ref, width } = useBarFill(pct);              // "fill from 0" on view
// ============================================================================

import { useEffect, useRef, useState } from 'react';
import { useScrollReveal } from '@/hooks/useScrollReveal';

const isBrowser = typeof window !== 'undefined';
function prefersReduced() {
  return (
    isBrowser &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

// easeOutExpo — a fast, cinematic settle (matches the AURUM --pp-ease feel).
const easeOutExpo = (t) => (t >= 1 ? 1 : 1 - Math.pow(2, -10 * t));

/**
 * Animate a number toward `value`. Re-runs whenever `value` changes while
 * `active` (so async-loaded data counts up from the last settled figure, and
 * a 0 → real transition reads as a roll-up). Returns the live float.
 *
 * @param {number} value  target number
 * @param {{active?:boolean, duration?:number}} [opts]
 */
export function useCountUp(value, { active = true, duration = 1200 } = {}) {
  const target = Number(value) || 0;
  const [display, setDisplay] = useState(0);
  const fromRef = useRef(0);
  const rafRef = useRef(0);

  useEffect(() => {
    if (!active) return undefined;

    if (prefersReduced() || duration <= 0) {
      fromRef.current = target;
      setDisplay(target);
      return undefined;
    }

    cancelAnimationFrame(rafRef.current);
    const from = fromRef.current;
    if (from === target) {
      setDisplay(target);
      return undefined;
    }

    let start = 0;
    const tick = (now) => {
      if (!start) start = now;
      const p = Math.min(1, (now - start) / duration);
      const eased = easeOutExpo(p);
      setDisplay(from + (target - from) * eased);
      if (p < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        fromRef.current = target;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [target, active, duration]);

  return display;
}

/**
 * "Fill from zero" for a progress bar: hold width at 0 until the track scrolls
 * into view, then hand the real percentage over so the CSS `width` transition
 * plays as a sweep. Under reduced motion useScrollReveal reports revealed
 * immediately and the bar CSS disables its own transition — so it just snaps.
 *
 * @param {number} pct  0..100
 * @param {{threshold?:number}} [opts]
 * @returns {{ref:Function|object, width:string, revealed:boolean}}
 */
export function useBarFill(pct, { threshold = 0.3 } = {}) {
  const { ref, revealed } = useScrollReveal({ once: true, threshold });
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  return { ref, revealed, width: revealed ? `${clamped}%` : '0%' };
}

export default useCountUp;
