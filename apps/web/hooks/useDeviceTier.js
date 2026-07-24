'use client';
// ============================================================================
// useDeviceTier — adaptive capability probe (AURUM cinematic foundation)
//
// Returns a coarse device class so 3D / motion / postFX can self-adapt and
// stay at 60fps on the 90%-low-end-Android install base — AND on the very
// common "mid desktop": an office laptop with an Intel integrated GPU, which
// reports 12 cores + 8GB and used to sail through the old scoring straight
// into the flagship budget at 14fps. Integrated graphics are now capped.
//
//   const { tier, isHigh, isMid, isLow, reducedMotion, ...budget } = useDeviceTier();
//
//   tier          'high' | 'mid' | 'low'   (SSR-safe: starts 'low', upgrades on mount)
//   isHigh        ONLY a discrete/Apple-class GPU. Reflections + bloom live here.
//   isMid         still gets real WebGL, but no render-target effects.
//   isLow         no WebGL scene at all — the 2D canvas stand-in.
//   dpr           hard-capped devicePixelRatio to feed <Canvas dpr={dpr}>
//   floors / embers / city / stars / reflector / bloom / postFX — render budget
//   ready         false during SSR / first paint, true once probed on the client
//
// Philosophy: START LEAN, and only ever *upgrade* on the static probe. The one
// exception is the runtime watchdog below — if the first seconds of real frames
// come in under 35fps we demote once. A one-off pop beats a permanent 14fps.
// ============================================================================

import { useEffect, useRef, useState } from 'react';

const RANK = { low: 0, mid: 1, high: 2 };
const ORDER = ['low', 'mid', 'high'];

// The probe spins up a throwaway WebGL context. Several components ask for the
// tier on the same page (page shell, Tower3D, SmoothScroll) — probe ONCE and
// hand out the cached verdict, or we pay for three GL contexts at first paint.
let _cached = null;

// Pure scoring function — exported so non-React code (e.g. a bare Three.js
// bootstrap) can ask for the same verdict without a hook.
export function scoreDevice(force = false) {
  if (_cached && !force) return _cached;
  return (_cached = computeScore());
}

function computeScore() {
  if (typeof navigator === 'undefined') {
    return { tier: 'low', cores: 4, memory: 4, reducedMotion: false, dpr: 1, gpu: '' };
  }

  const cores = navigator.hardwareConcurrency || 4;
  // deviceMemory is Chrome/Android only and capped at 8; undefined on iOS/FF.
  const memory = navigator.deviceMemory || (cores >= 8 ? 8 : 4);

  const ua = (navigator.userAgent || '').toLowerCase();
  const isMobile = /android|iphone|ipad|ipod|mobile/.test(ua);
  const isAndroid = /android/.test(ua);
  const isApplePhone = /iphone|ipad|ipod/.test(ua);

  const reducedMotion =
    typeof window !== 'undefined' &&
    window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const rawDpr = (typeof window !== 'undefined' && window.devicePixelRatio) || 1;

  // ---- Scoring: 'high' must be EARNED, not defaulted into. ------------------
  let score = 0;
  if (cores >= 12) score += 2;
  else if (cores >= 8) score += 1;
  else if (cores <= 3) score -= 2;
  else if (cores <= 5) score -= 1;

  if (memory >= 8) score += 1;
  else if (memory <= 3) score -= 2;

  if (!isMobile) score += 1; // a desktop is a mild hint, no longer a free pass
  if (isAndroid && memory <= 4) score -= 1; // typical budget Android

  // A GPU sniff via WebGL — cheap, and the single strongest signal we have.
  // `ceiling` hard-caps the verdict regardless of how many CPU cores boast.
  let gpu = '';
  let ceiling = 'high';
  // FLOOR — the counterpart to `ceiling`. A real desktop GPU with a working,
  // non-software WebGL context can always afford at least the LEAN flagship path
  // (measured: integrated Iris Xe holds 60fps on it). Without this, a modest-core
  // integrated desktop scored its way down to 'low' and silently got the CLASSIC
  // hero — hiding the entire scroll-flight from capable machines, the owner's
  // included. Only set for non-mobile, non-software GPUs; weak Android, software
  // renderers, no-WebGL and reduced-motion never raise it and keep the 2D path.
  let floor = 'low';
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (gl) {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = String((dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || '');
      const r = gpu.toLowerCase();
      if (/swiftshader|software|llvmpipe|basic render|mali-4|mali-t|adreno [1-5]/.test(r)) {
        score -= 6;
        ceiling = 'low';
      } else if (/intel|uhd graphics|iris|hd graphics|vega \d|radeon\(tm\) graphics|microsoft basic/.test(r)) {
        // Integrated graphics. Perfectly capable of a clean 60fps WebGL scene —
        // and completely unable to afford a 1024² reflection render-target plus
        // a bloom pass on top. THIS is the case that was silently landing on the
        // flagship budget.
        ceiling = 'mid';
        if (!isMobile) floor = 'mid'; // capable integrated desktop → never 'low'
      } else if (/geforce (mx|8\d\d|9\d\d)|\bgt \d{3}\b|gtx (6|7|9)\d\d|radeon r\d 2\d\d/.test(r)) {
        // Weak / ancient discrete parts (MX150, GT 730, GTX 750…). They read as
        // "discrete" and used to collect the +3 straight into the flagship budget,
        // but they cannot afford a live reflection target plus a bloom chain.
        ceiling = 'mid';
        if (!isMobile) floor = 'mid';
      } else if (/apple m\d|nvidia|geforce|rtx|gtx|quadro|radeon rx|radeon pro|adreno 7|adreno 8/.test(r)) {
        score += 3;
      } else if (/mali-g|adreno 6/.test(r)) {
        score -= 1;
        ceiling = 'mid';
      }
      // Renderer string withheld (Safari/iOS, privacy.resistFingerprinting):
      // fall back on the platform hint rather than assuming the worst.
      if (!gpu && isApplePhone && cores >= 6) score += 3;
      if (!gpu && !isMobile) { ceiling = 'mid'; floor = 'mid'; } // unknown desktop GPU: cap high, but a working WebGL desktop still earns the lean flight
    } else {
      score -= 6; // no WebGL at all -> definitely lean
      ceiling = 'low';
    }
  } catch {
    ceiling = 'mid'; // GPU probe unavailable — never promote blind
  }

  let tier = score >= 5 ? 'high' : score >= 2 ? 'mid' : 'low';
  if (RANK[tier] > RANK[ceiling]) tier = ceiling; // cap: never above the GPU's ceiling
  if (RANK[tier] < RANK[floor]) tier = floor; // floor: a real WebGL desktop is never 'low'
  // Reduced motion is an explicit user instruction — always the lean path.
  if (reducedMotion) tier = 'low';

  return { tier, cores, memory, reducedMotion, dpr: rawDpr, isMobile, gpu, score };
}

// Render budgets keyed by tier — spread straight into your scene config.
// dprCap is the HARD ceiling on devicePixelRatio: an Intel laptop at dpr 2 is
// pushing 4× the pixels of dpr 1 for a difference nobody sees on a dark scene.
const BUDGET = {
  high: {
    maxLights: 4, shadows: false, postFX: true, bloom: true, reflector: true,
    stars: true, floors: 34, embers: 240, city: 96, particles: 1,
    dprCap: 1.5, samples: 0, targetFps: 60,
  },
  mid: {
    maxLights: 3, shadows: false, postFX: false, bloom: false, reflector: false,
    stars: false, floors: 22, embers: 80, city: 40, particles: 0.4,
    dprCap: 1.25, samples: 0, targetFps: 60,
  },
  low: {
    maxLights: 2, shadows: false, postFX: false, bloom: false, reflector: false,
    stars: false, floors: 16, embers: 0, city: 20, particles: 0,
    dprCap: 1, samples: 0, targetFps: 60,
  },
};

/**
 * Runtime rescue hatch. The static probe can only guess; real frames cannot lie.
 * Samples rAF for ~1.6s shortly after mount and demotes ONE tier if the page is
 * genuinely crawling. Demote-only, once, and only inside the first few seconds
 * so it can never pop mid-session.
 */
function useFpsWatchdog(tier, enabled, onDemote) {
  const fired = useRef(false);
  useEffect(() => {
    if (!enabled || fired.current || tier === 'low' || typeof window === 'undefined') return undefined;
    let raf = 0;
    let frames = 0;
    let t0 = 0;
    let cancelled = false;
    // Let the scene finish compiling shaders / uploading textures first, so we
    // measure steady state rather than the (always janky) first second.
    const start = setTimeout(() => {
      const tick = (now) => {
        if (cancelled) return;
        if (!t0) t0 = now;
        frames++;
        if (now - t0 < 1600) raf = requestAnimationFrame(tick);
        else {
          const fps = frames / ((now - t0) / 1000);
          // 45, not 35: on a 60Hz panel a healthy scene reads 58-60, so anything
          // in the 40s is already visibly janky — exactly the "slow desktop that
          // squeaked past the static probe" case this hatch exists for.
          if (fps < 45 && !fired.current) {
            fired.current = true;
            onDemote(fps);
          }
        }
      };
      raf = requestAnimationFrame(tick);
    }, 2500);
    return () => {
      cancelled = true;
      clearTimeout(start);
      cancelAnimationFrame(raf);
    };
  }, [tier, enabled, onDemote]);
}

export function useDeviceTier({ watchdog = false } = {}) {
  // SSR + first paint: assume low so we never ship heavy work before we've
  // confirmed the device can take it.
  const [probe, setProbe] = useState({
    tier: 'low',
    cores: 4,
    memory: 4,
    reducedMotion: false,
    dpr: 1,
    isMobile: true,
    gpu: '',
    ready: false,
  });

  useEffect(() => {
    setProbe({ ...scoreDevice(), ready: true });

    // React live to a reduced-motion toggle (accessibility settings mid-session).
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = () => setProbe({ ...scoreDevice(true), ready: true });
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  const demote = useRef(() => {});
  demote.current = () =>
    setProbe((p) => {
      const next = ORDER[Math.max(0, RANK[p.tier] - 1)];
      return next === p.tier ? p : { ...p, tier: next, demoted: true };
    });
  useFpsWatchdog(probe.tier, watchdog && probe.ready, (fps) => {
    if (process.env.NODE_ENV !== 'production') {
      // eslint-disable-next-line no-console
      console.info(`[tier] watchdog measured ${fps.toFixed(1)}fps — demoting from "${probe.tier}"`);
    }
    demote.current();
  });

  const budget = BUDGET[probe.tier] || BUDGET.low;
  return {
    ...probe,
    ...budget,
    dpr: Math.min(probe.dpr || 1, budget.dprCap),
    rank: RANK[probe.tier],
    isHigh: probe.tier === 'high',
    isMid: probe.tier === 'mid',
    isLow: probe.tier === 'low',
    // Anything that can hold a real WebGL scene at 60fps.
    can3D: probe.tier !== 'low',
  };
}

export default useDeviceTier;
