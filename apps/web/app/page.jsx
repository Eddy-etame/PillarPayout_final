'use client';

// ============================================================================
// Home — THE ASCENT. A single continuous camera flight UP the living pillar,
// driven by scroll. A fixed full-viewport canvas whose framing is scrubbed by
// page-scroll progress: scrolling literally flies you up the tower, from the
// plaza to the crowning beacon. The tower IS the live game — it charges with
// the real multiplier from useGame.
//
//   Narrative acts are overlaid at altitudes as you rise:
//     base        → HERO (logo + headline + CTA + the elevator indicator)
//     mid         → TEMPS RÉEL (the live, one-room truth)
//     higher      → LE PROTOCOLE / ÉQUITÉ PROUVABLE (the live verifier teaser)
//     traverse    → the three pillars of the product, running sideways
//     near-summit → COMMUNAUTÉ (who cashes out, who stays too long)
//     summit      → ENTER (the payoff)
//
// ── ONE STORY, TWO BACKDROPS ────────────────────────────────────────────────
// 90% of this product's market is a smartphone-only, budget-Android market —
// exactly the devices that score 'low' and never get WebGL. The ascent used to
// be gated behind that probe: low tier fell back to an old centred logo hero
// with NO climb promise at all, i.e. the entire product narrative was invisible
// to nine users out of ten.
//
// The narrative is DOM + CSS. The eyebrows, the elevator indicator, the metre
// readout, the chapter swaps, the sideways traverse, the live room data — all
// of it is transform/opacity resolved from custom properties, and costs
// essentially nothing. Only the r3f flight is expensive. So the tree below is
// rendered IDENTICALLY on every tier and the ONLY thing that swaps is what
// stands behind it:
//
//     high / mid  → <Tower3D>     the real WebGL monument, camera flown by scroll
//     low         → <TowerCanvas> the cheap 2D pillar, layer translated by scroll
//
// Both read the SAME scroll number (progressRef / --asc), so the promise the
// base makes — "défilez, la caméra décolle" — is kept on both paths.
// Reduced motion: the engine settles every scrubbed value at its resting state
// and subscribes to nothing; the CSS un-pins the scenes. The story stays fully
// readable, the motion is stilled.
// ============================================================================

import { Fragment, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useGame } from '@/hooks/useGame';
import { useDeviceTier } from '@/hooks/useDeviceTier';
import { useScrollReveal } from '@/hooks/useScrollReveal';
import TowerCanvas from '@/components/TowerCanvas';
import { Badge, Modal, Button, useToast } from '@/components/ui';
import { formatNumber, formatMultiplier, multiplierTier } from '@/lib/format';
import styles from './page.module.css';

// The real WebGL monument. r3f can't SSR, so it's a client-only dynamic import;
// the 2D TowerCanvas stands in during SSR / first paint and on low-tier devices.
const Tower3D = dynamic(() => import('@/components/Tower3D'), { ssr: false, loading: () => null });

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const isBrowser = typeof window !== 'undefined';

// French phase labels + Badge tone for the live strip.
const PHASES = {
  idle: { label: 'CONNEXION', tone: 'gold' },
  betting: { label: 'MISES OUVERTES', tone: 'gold' },
  running: { label: 'EN ASCENSION', tone: 'mint' },
  crashed: { label: 'EFFONDRÉ', tone: 'crash' },
};

// The tape's skeleton width when there is no real history yet. Twelve blanks
// keep the marquee's rhythm without inventing twelve crash points that never
// happened — a fake result strip is the one thing worse than an empty one.
const TAPE_SKELETON = [58, 52, 64, 50, 60, 54, 68, 50, 56, 62, 52, 66];

// The published constant of the engine (apps/game-server/src/config.js →
// HOUSE_EDGE, default 0.10). The socket echoes it back in `hello`, but it is a
// FACT, not a reading: it renders on first paint, offline, and in SSR HTML.
const PUBLISHED_HOUSE_EDGE = 0.1;

// 10 → "10", 9.5 → "9,5". French decimal comma, no trailing ",0".
const formatPct = (n) => {
  const v = Math.round(Number(n) * 10) / 10;
  return (Number.isInteger(v) ? String(v) : v.toFixed(1)).replace('.', ',');
};

// ── THE ALTITUDES ────────────────────────────────────────────────────────────
// Every floor the camera flies through, bottom → top. The hero renders this as
// an elevator indicator so the whole climb is PROMISED before you scroll a
// single pixel — the acts below are the payoff, not a surprise. Keep in sync
// with the section ids / eyebrows further down this file.
const ALTITUDES = [
  { n: '00', label: 'LA BASE' },
  { n: '01', label: 'TEMPS RÉEL' },
  { n: '02', label: 'LE PROTOCOLE' },
  { n: '03', label: 'ÉQUITÉ' },
  { n: '04', label: 'TRAVERSÉE' },
  { n: '05', label: 'COMMUNAUTÉ' },
];
// Stated height of the monument. The hero's readout climbs from 000 M toward
// this as the page scrolls, so the altitude number is the FIRST thing that
// moves — proof, within one wheel notch, that scrolling is flying.
const TOWER_M = 512;

const FEATURES = [
  {
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" />
      </svg>
    ),
    title: 'Temps réel',
    text: 'Multijoueur en direct via WebSocket. Le pilier monte au même instant pour toute la salle — pas de décalage, pas de manipulation.',
  },
  {
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3 4 6v6c0 5 3.4 7.9 8 9 4.6-1.1 8-4 8-9V6l-8-3z" />
        <path d="m9 12 2 2 4-4" />
      </svg>
    ),
    title: 'Équité prouvable',
    text: 'La graine du serveur est engagée par hash avant chaque tour, puis révélée après la chute. Recalculez, comparez, confirmez.',
  },
  {
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.5 8.9 8.9 0 0 1-4-.9L3 20l1.4-5A8.4 8.4 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5z" />
      </svg>
    ),
    title: 'Communauté en direct',
    text: 'Chat en temps réel et flux des mises et des retraits. Voyez qui encaisse — et qui reste une seconde de trop.',
  },
];

// ── (b) THE PINNED CHAPTER ───────────────────────────────────────────────────
// Three panels that swap IN PLACE while the stage stays pinned to the viewport.
// `s`/`e` are the --pin windows each card lives inside (see .chapCard in CSS);
// the last card's `e` is out past 1 so it never fades before the pin releases.
const CHAPTER = [
  {
    n: '01',
    key: 'ENGAGEMENT',
    title: 'La graine est scellée avant votre mise.',
    text: 'Le serveur publie l’empreinte SHA-256 de sa graine secrète avant que la table n’ouvre. À partir de cet instant il ne peut plus la changer sans que le hash cesse de correspondre.',
    stat: 'SHA-256',
    statLabel: 'empreinte publiée',
    s: -0.04,
    e: 0.38,
  },
  {
    n: '02',
    key: 'ASCENSION',
    title: 'Le pilier monte pour toute la salle.',
    text: 'Un seul tour, une seule vérité, diffusée par WebSocket à la milliseconde. Vous encaissez quand vous décidez — pas quand un serveur décide pour vous.',
    stat: 'WSS',
    statLabel: 'même instant, tous',
    s: 0.32,
    e: 0.72,
  },
  {
    n: '03',
    key: 'RÉVÉLATION',
    title: 'Vous recalculez le point de chute.',
    text: 'Après l’effondrement la graine est révélée en clair. Hachez-la, comparez à l’engagement, recombinez avec votre graine client — le point de crash tombe exactement au même endroit.',
    stat: '100%',
    statLabel: 'tours rejouables',
    s: 0.66,
    e: 9,
  },
];

// ── (d) THE HORIZONTAL RUN ───────────────────────────────────────────────────
// The section that travels SIDEWAYS while the page scrolls down. Panels are the
// three pillars of the product plus a lead-in and a closing count-up board.
const TRAVERSE = [
  {
    kind: 'lead',
    eyebrow: 'ALTITUDE 04 · TRAVERSÉE',
    title: 'On ne monte pas seulement.',
    gold: 'On traverse.',
    text: 'Trois raisons de rester une seconde de plus.',
    // The sideways run only exists where the scene is pinned. On a phone (and
    // under reduced motion) the track un-pins into an honest stack — so the
    // sentence that promises it is hidden there rather than lying to 90% of
    // the audience. See .hLeadWide.
    wide: 'Continuez à défiler — la salle défile de côté.',
  },
  ...FEATURES.map((f, i) => ({ kind: 'feature', n: String(i + 1).padStart(2, '0'), ...f })),
  { kind: 'board' },
];

// ─────────────────────────────────────────────────────────────────────────────
// Motion primitives (module scope so they aren't re-created every render)
// ─────────────────────────────────────────────────────────────────────────────

/** Reveal-on-enter wrapper using the Foundation hook + global .pp-reveal CSS. */
function Reveal({ as: Tag = 'div', variant = '', stagger = false, className = '', threshold = 0.16, children, ...rest }) {
  const { ref, revealed } = useScrollReveal({ threshold });
  const cls = [
    'pp-reveal',
    variant,
    stagger ? 'pp-reveal--stagger' : '',
    revealed ? 'is-in' : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Tag ref={ref} className={cls} {...rest}>
      {children}
    </Tag>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// THE SCROLL-MOTION LAYER — one listener, one rAF, zero React state per frame.
//
// Everything that moves with the wheel on this page is driven from the single
// `useLandingMotion` subscription below. It reads scroll once, batches EVERY
// layout read, then writes CSS custom properties (and three direct transforms)
// straight onto ref'd DOM nodes. Nothing here ever calls setState — a previous
// version put continuous scroll values in React state and cost ~300 commits per
// 5s scroll, which starved the WebGL tower's render loop. Never reintroduce it.
//
// What it drives:
//   (a) the tower ascent scrub  → progressRef (read by Tower3D's camera rig)
//   (b) the pinned chapter      → --pin on the scene (cards swap in place)
//   (c) headline word masks +
//       block reveals + count-ups→ --enter on each [data-enter] section
//   (d) the horizontal run      → --hx / --hshift on the sideways track
//   plus the top rail, the hero parallax and the "MONTER" cue.
// ═════════════════════════════════════════════════════════════════════════════

/** Formatters the scrubbed count-ups address by name via `data-fmt`. */
const COUNT_FMT = {
  pct1: (v) => `${v.toFixed(1)}%`,
  mult: (v) => formatMultiplier(v),
  int: (v) => formatNumber(v),
};
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

/**
 * Monotone "warped distance" from `top` to `y`, where scroll inside a zone
 * counts for only `w` of its real length.
 *
 * The pinned chapter and the horizontal run add ~5 viewports of scroll that are
 * NOT altitude — if the camera flight were mapped linearly over the whole page
 * it would crawl. Weighting those two zones down keeps the ascent moving at the
 * same speed it always did through the vertical acts, and makes the flight
 * visibly HOLD while the pinned chapter plays and the traverse runs sideways.
 */
function warpedTravel(top, end, zones, y) {
  const yy = Math.min(Math.max(y, top), end);
  let d = 0;
  let cur = top;
  for (let i = 0; i < zones.length; i += 1) {
    const z = zones[i];
    if (yy <= cur) break;
    const a = Math.max(z[0], cur);
    if (yy <= a) break;
    d += a - cur;
    const e = Math.min(yy, z[1]);
    if (e > a) {
      d += (e - a) * z[2];
      cur = e;
    } else {
      cur = a;
    }
  }
  if (yy > cur) d += yy - cur;
  return d;
}

function useLandingMotion({ enabled, k, mode }) {
  const rootRef = useRef(null);   // <main> — the census root
  const barRef = useRef(null);    // top progress rail
  const flatRef = useRef(null);   // (a) the 2D backdrop layer — low tier's "camera"
  const frameRef = useRef(null);  // hero frame — carries --hp / --asc for the base instruments
  const heroRef = useRef(null);   // hero copy block (rise + fade)
  const cueRef = useRef(null);    // "MONTER" cue
  const wrapRef = useRef(null);   // acts wrapper — the ascent range
  const pinRef = useRef(null);    // (b) pinned chapter scene
  const horizRef = useRef(null);  // (d) horizontal scene
  const trackRef = useRef(null);  // (d) the sideways track
  const progressRef = useRef(0);  // (a) 0..1 handed to the camera
  const kRef = useRef(k);
  kRef.current = k;

  useEffect(() => {
    if (!enabled || !isBrowser) return undefined;
    const root = rootRef.current;
    if (!root) return undefined;

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    // One DOM census. React keeps these nodes identity-stable across re-renders,
    // so the engine never has to query again — and never touches the React tree.
    const scenes = Array.from(root.querySelectorAll('[data-enter]')).map((el) => ({
      el,
      // A count-up inside the horizontal run must not be driven by the section
      // entering (that happens ~2 viewports before you reach the board panel) —
      // it rides the sideways travel instead.
      driver: el.getAttribute('data-count-driver') || 'enter',
      counts: Array.from(el.querySelectorAll('[data-countup]')).map((c) => ({ el: c, last: '' })),
    }));
    const pinCounter = root.querySelector('[data-pin-counter]');
    // The hero's altitude readout — the only text the base instruments animate.
    const altRead = root.querySelector('[data-alt-m]');
    const pinLabel = root.querySelector('[data-pin-label]');
    const pinLabels = (pinLabel?.getAttribute('data-pin-label') || '').split('|');
    const pinN = CHAPTER.length;

    const settleCounts = (s, p) => {
      for (let i = 0; i < s.counts.length; i += 1) {
        const c = s.counts[i];
        const raw = c.el.getAttribute('data-countup');
        if (raw == null || raw === '') continue; // live value not in yet — keep the em dash
        const target = Number(raw);
        if (!Number.isFinite(target)) continue;
        const fmt = COUNT_FMT[c.el.getAttribute('data-fmt')] || COUNT_FMT.int;
        const next = fmt(target * p);
        if (next !== c.last) {
          c.last = next;
          c.el.textContent = next;
        }
      }
    };

    // prefers-reduced-motion: settle every scrubbed value at its resting state
    // once, subscribe to nothing, move nothing.
    if (reduced) {
      for (const s of scenes) {
        s.el.style.setProperty('--enter', '1');
        settleCounts(s, 1);
      }
      pinRef.current?.style.setProperty('--pin', '1');
      horizRef.current?.style.setProperty('--hx', '0');
      progressRef.current = 0.5;
      return undefined;
    }

    // change-guarded writes: a custom property that did not move costs nothing
    const cache = new WeakMap();
    const setNum = (el, name, v) => {
      if (!el) return;
      let s = cache.get(el);
      if (!s) {
        s = {};
        cache.set(el, s);
      }
      const t = v.toFixed(4);
      if (s[name] === t) return;
      s[name] = t;
      el.style.setProperty(name, t);
    };

    let ticking = false;
    let raf = 0;
    let lastPinIdx = -1;
    let lastShift = -1;
    let lastAltM = -1;

    const run = () => {
      ticking = false;
      const doc = document.documentElement;
      const y = window.scrollY || doc.scrollTop || 0;
      const vh = window.innerHeight || 800;
      const max = doc.scrollHeight - doc.clientHeight;

      // ── READ PHASE ── every layout read happens here, back to back, so the
      // browser flushes ONE recalc for the whole frame instead of N.
      const wrapR = wrapRef.current?.getBoundingClientRect();
      const pinR = pinRef.current?.getBoundingClientRect();
      const horR = horizRef.current?.getBoundingClientRect();
      const trackW = trackRef.current?.offsetWidth || 0;
      const viewW = doc.clientWidth || vh;
      const rects = new Array(scenes.length);
      for (let i = 0; i < scenes.length; i += 1) rects[i] = scenes[i].el.getBoundingClientRect();

      // ── WRITE PHASE ────────────────────────────────────────────────────────
      const kk = kRef.current;

      setNum(barRef.current, '--p', max > 0 ? clamp(y / max) : 0);

      const hp = clamp(y / vh);
      if (heroRef.current) {
        heroRef.current.style.transform = kk ? `translate3d(0, ${(hp * -64 * kk).toFixed(2)}px, 0)` : '';
        heroRef.current.style.opacity = kk ? String(clamp(1 - hp * 0.9 * kk)) : '';
      }
      if (cueRef.current) cueRef.current.style.opacity = kk ? String(clamp(1 - hp * 2.2)) : '';
      // The base instruments (head rail, ladder, readout) leave on their OWN,
      // slower schedule than the copy — so the last thing you see of the hero is
      // the altitude marker actually climbing off 00. That is the handoff.
      setNum(frameRef.current, '--hp', hp);

      // (a) THE ASCENT — warped so the pinned + horizontal beats hold altitude
      if (wrapR) {
        const top = y + wrapR.top;
        const end = top + wrapR.height - vh;
        const zones = [];
        if (pinR) {
          const a = y + pinR.top;
          zones.push([a, a + pinR.height - vh, 0.12]);
        }
        if (horR) {
          const a = y + horR.top;
          zones.push([a, a + horR.height - vh, 0.12]);
        }
        if (zones.length > 1 && zones[1][0] < zones[0][0]) zones.reverse();
        const total = warpedTravel(top, end, zones, end);
        progressRef.current = total > 0 ? clamp(warpedTravel(top, end, zones, y) / total) : 0;
      }

      // The hero's elevator indicator rides the SAME number the camera does, so
      // the promise the base makes is literally the flight the page performs.
      setNum(frameRef.current, '--asc', progressRef.current);
      // …and so does the low-tier backdrop. On the flagship path progressRef is
      // read by Tower3D's camera rig; on the 2D path the identical number
      // translates the whole (already composited) canvas layer — one transform,
      // no repaint, no WebGL. Same flight, same budget as a scrollbar.
      setNum(flatRef.current, '--asc', progressRef.current);
      if (altRead) {
        const m = Math.round(progressRef.current * TOWER_M);
        if (m !== lastAltM) {
          lastAltM = m;
          altRead.textContent = String(m).padStart(3, '0');
        }
      }

      // (b) THE PINNED CHAPTER — cards swap in place across the pin's span.
      // The chapter finishes at 86% of the span; the tail is a hold-and-release
      // so the stage dissolves BEFORE the sticky lets go (otherwise the last
      // card scrolls up straight through the next act's headline).
      if (pinR) {
        const span = pinR.height - vh;
        const raw = span > 0 ? clamp(-pinR.top / span) : 0;
        const p = clamp(raw / 0.86);
        setNum(pinRef.current, '--pin', p);
        setNum(pinRef.current, '--rel', clamp((raw - 0.88) / 0.12));
        const idx = Math.min(pinN - 1, Math.max(0, Math.floor(p * pinN)));
        if (idx !== lastPinIdx) {
          lastPinIdx = idx;
          if (pinCounter) pinCounter.textContent = String(idx + 1).padStart(2, '0');
          if (pinLabel && pinLabels[idx]) pinLabel.textContent = pinLabels[idx];
        }
      }

      // (d) THE HORIZONTAL RUN — the track slides by exactly its own overflow
      let hx = 0;
      if (horR) {
        const span = horR.height - vh;
        const raw = span > 0 ? clamp(-horR.top / span) : 0;
        hx = clamp(raw / 0.9);
        setNum(horizRef.current, '--hx', hx);
        setNum(horizRef.current, '--rel', clamp((raw - 0.91) / 0.09));
        const shift = Math.max(0, trackW - viewW);
        if (shift !== lastShift) {
          lastShift = shift;
          horizRef.current.style.setProperty('--hshift', `${shift}px`);
        }
      }

      // (c) per-section enter progress — one property drives every word mask,
      // block reveal and count-up inside that section (all resolved in CSS).
      for (let i = 0; i < scenes.length; i += 1) {
        const s = scenes[i];
        const e = clamp((vh - rects[i].top) / (vh * 0.62));
        setNum(s.el, '--enter', e);
        if (!s.counts.length) continue;
        settleCounts(
          s,
          s.driver === 'hx'
            ? easeOutCubic(clamp((hx - 0.46) / 0.42))
            : easeOutCubic(clamp((e - 0.12) / 0.72))
        );
      }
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
    // `mode` matters: the device probe resolves AFTER first paint, so the very
    // first tree can be the classic path. Without re-running here the engine
    // would keep a census taken against a DOM that no longer exists (refs still
    // work — querySelector results do not), and every text-driven value (the
    // chapter counter, the count-ups) would silently freeze at its SSR value.
  }, [enabled, mode]);

  return { rootRef, barRef, flatRef, frameRef, heroRef, cueRef, wrapRef, pinRef, horizRef, trackRef, progressRef };
}

/**
 * (c) A headline split into masked words. Each word only carries its index —
 * the reveal is resolved entirely in CSS from the section's inherited --enter,
 * so a 12-word headline costs the engine ONE property write, not twelve.
 */
function Words({ text, className = '', from = 0 }) {
  const parts = String(text).split(' ');
  return parts.map((w, i) => (
    // eslint-disable-next-line react/no-array-index-key
    <Fragment key={`${w}-${i}`}>
      <span className={styles.wm}>
        <span className={`${styles.wi} ${className}`} style={{ '--i': from + i }}>
          {w}
        </span>
      </span>
      {i < parts.length - 1 ? ' ' : null}
    </Fragment>
  ));
}


export default function Home() {
  const g = useGame();
  const toast = useToast();
  const baseTier = useDeviceTier();

  const [fairOpen, setFairOpen] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [installed, setInstalled] = useState(false);
  // ?wow=1 forces the flagship 3D path (used for headless capture / QA on
  // software-WebGL where the device probe is conservative).
  const [forceWow, setForceWow] = useState(false);
  useEffect(() => {
    if (typeof window !== 'undefined' && /[?&]wow=1/.test(window.location.search)) setForceWow(true);
  }, []);

  const tier = forceWow
    ? { ...baseTier, tier: 'high', isHigh: true, isLow: false, can3D: true, reducedMotion: false }
    : baseTier;

  // Render the true WebGL monument on any device that can hold a real scene —
  // 'mid' (integrated graphics) gets the flight too, just on the lean budget
  // (no reflections, no bloom, fewer floors). Only the genuinely weak 'low'
  // tier falls back to the 2D canvas, as it does during first paint.
  //
  // NOTE: this now decides the BACKDROP ONLY. The narrative — every act, the
  // elevator, the altitude readout, the live room data — renders on every tier.
  const use3D = (tier.can3D || forceWow) && !tier.reducedMotion;

  // Parallax intensity: off under reduced motion, softened on low tier.
  const k = tier.reducedMotion ? 0 : tier.isHigh ? 1 : 0.5;

  // THE SCROLL-MOTION LAYER — one listener, one rAF, everything written to the
  // DOM as custom properties.
  const { rootRef, barRef, flatRef, frameRef, heroRef, cueRef, wrapRef, pinRef, horizRef, trackRef, progressRef } =
    useLandingMotion({ enabled: true, k, mode: use3D ? 'ascent' : 'flat' });

  // --- PWA install nudge (native beforeinstallprompt) ----------------------
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    if (standalone) setInstalled(true);

    const onPrompt = (e) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };
    const onInstalled = () => {
      setInstalled(true);
      setDeferredPrompt(null);
      toast?.success?.('PillarPayout est installé.');
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [toast]);

  const install = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    try {
      await deferredPrompt.userChoice;
    } catch {
      /* user dismissed — nothing to do */
    }
    setDeferredPrompt(null);
  };

  // --- derived live values -------------------------------------------------
  // THE RULE ON THIS PAGE: a number is either REAL or it is not shown as a
  // number at all. No em dashes, no zeros standing in for "we don't know yet".
  // `link` gives us three honest presentations instead of one broken one.
  const live = g.link === 'live';
  const waiting = g.link === 'connecting'; // skeleton, not a dash
  const offline = g.link === 'offline';    // words, not a dash

  const realHistory = g.history && g.history.length ? g.history.map((h) => h.crashPoint) : null;
  const last = realHistory ? realHistory[0] : null;
  const phase = PHASES[g.phase] || PHASES.idle;
  const online = live ? formatNumber(g.connectedPlayers) : null;
  const round = g.roundId ? `#${g.roundId}` : null;

  // The house edge is NOT a live reading. It is a published constant of the
  // engine (HOUSE_EDGE, 0.10) that the server merely echoes — so it renders as
  // plain text on first paint, before any socket, and never animates from a
  // dash. This is the single cheapest credibility line on the page.
  const edgeRatio = Number.isFinite(g.houseEdge) ? g.houseEdge : PUBLISHED_HOUSE_EDGE;
  const edgeText = `${formatPct(edgeRatio * 100)} %`;
  const rtpText = `${formatPct((1 - edgeRatio) * 100)} %`;

  const avg = realHistory ? realHistory.reduce((s, m) => s + m, 0) / realHistory.length : null;
  const seedShort = g.serverSeedHash ? `${g.serverSeedHash.slice(0, 14)}…` : null;

  // The tape only ever carries REAL crash points. With none in hand it runs as
  // a skeleton (rhythm kept, no invented results) — inventing 12 plausible
  // multipliers would be fabricating a game history that never happened.
  const marquee = realHistory ? [...realHistory, ...realHistory] : null;

  const installCard = (
    // The grounded footer makes the SAME offer, in full. The floating bar must
    // never argue with it — the guard slides the bar away while this card is in
    // the bottom strip. See components/InstallPrompt.jsx.
    <div className={styles.installCard} data-install-guard>
      <div className={styles.installLeft}>
        <span className={styles.installIcon}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="6" y="2" width="12" height="20" rx="3" />
            <path d="M12 18h.01" />
          </svg>
        </span>
        <div className={styles.installText}>
          <h3>Installez l’application</h3>
          <p>
            Ajoutez PillarPayout à votre écran d’accueil — plein écran, plus rapide, sans
            passer par un magasin d’applications.
          </p>
        </div>
      </div>

      <div className={styles.installActions}>
        {installed ? (
          <Badge tone="mint" dot>
            APPLICATION INSTALLÉE
          </Badge>
        ) : deferredPrompt ? (
          <Button variant="gold" onClick={install}>
            Installer l’application
          </Button>
        ) : (
          <>
            <Link href="/play" className="pp-btn pp-btn--gold">
              Ouvrir le jeu
            </Link>
            <span className={styles.installHint}>
              Sur iPhone : <b>Partager</b> → <b>Sur l’écran d’accueil</b>.
            </span>
          </>
        )}
      </div>
    </div>
  );

  const verifyModal = (
    <Modal
      open={fairOpen}
      onClose={() => setFairOpen(false)}
      title="Vérifier un tour"
      footer={
        <Link
          href="/fairness"
          className="pp-btn pp-btn--gold pp-btn--block"
          onClick={() => setFairOpen(false)}
        >
          Ouvrir la page Équité
        </Link>
      }
    >
      <div className={styles.modalSteps}>
        <div className={styles.modalStep}>
          <span>1</span>
          <p>
            Avant le tour, notez le <b>hash de la graine serveur</b> (SHA-256) affiché en haut de la
            table de jeu. Il est publié avant toute mise.
          </p>
        </div>
        <div className={styles.modalStep}>
          <span>2</span>
          <p>
            Après la chute, le serveur révèle la <b>graine en clair</b>. Son hash SHA-256 doit être
            identique à celui engagé — sinon, le tour est invalide.
          </p>
        </div>
        <div className={styles.modalStep}>
          <span>3</span>
          <p>
            Combinez la graine serveur, la graine client et le n° de tour, puis <b>recalculez le
            point de crash</b>. Il correspond exactement au résultat affiché.
          </p>
        </div>
      </div>
    </Modal>
  );

  // ══════════════════════════════════════════════════════════════════════════
  // ONE PATH — the continuous scroll-driven flight up the pillar. The backdrop
  // is the only thing the device tier decides.
  // ══════════════════════════════════════════════════════════════════════════
  return (
    <main ref={rootRef} className={styles.page}>
      <div ref={barRef} className="pp-scrollbar" aria-hidden="true" />

      {/* the living monument — one fixed canvas for the whole flight */}
      <div
        ref={flatRef}
        className={styles.ascCanvas}
        data-flat={use3D ? undefined : 'true'}
        aria-hidden="true"
      >
        {use3D ? (
          <Tower3D
            multiplier={g.multiplier}
            phase={g.phase}
            crashPoint={g.crashPoint}
            interactive
            demo
            forceHigh={forceWow}
            progressRef={progressRef}
            // The hero canvas is the FULL viewport and lives behind text — the
            // most expensive surface on the site. We still refuse dpr 2 (at
            // 1440px that is 8.3M fragments a frame for a dark scene nobody
            // inspects pixel-for-pixel), but we never render BELOW native:
            // mid was 0.85, i.e. a 1224×765 buffer upscaled to 1440×900 — a
            // visible 28% pixel cut, and a cut we do not need. Measured proof:
            // the flagship path renders 1:1 at 1440×900 with strictly MORE work
            // (bloom, postFX, stars, 34 floors vs 22) and holds 60.2fps at every
            // scroll position. The 60fps came from waste removal — instancing,
            // the dropped reflector, the offscreen pause — not from soft pixels.
            dprCap={tier.isHigh ? 1.25 : 1.0}
            // Pause the whole render loop once the flight is over and the
            // opaque grounded footer covers the fixed canvas.
            observeRef={wrapRef}
          />
        ) : (
          // LOW TIER — the same monument, drawn in 2D. No WebGL, no shaders,
          // no postFX. The ascent is the layer's own transform (see
          // .ascCanvas[data-flat] in the CSS), driven by the same --asc the
          // elevator indicator reads. `observeRef` stops the draw loop the
          // moment the opaque grounded footer covers it, exactly like Tower3D.
          //
          // BUDGET. The narrative above is free — measured, the DOM story
          // scrolls at ~56fps with the CPU throttled 4x. This canvas was not:
          // full-bleed, 132svh, redrawn 60x a second, on the tier that is by
          // definition struggling. Two levers, neither of which touches a pixel
          // anyone can see through the vignette:
          //   dprCap 1  — TowerCanvas's own doc already prescribes 1 for "the
          //               landing page's full-page fixed backdrop"; the call
          //               site just never passed it and inherited 1.25, i.e.
          //               ~56% more fragments than intended, every frame.
          //   fpsCap 30 — this instance is ambient scenery, not the game table.
          //               Halving the sample rate halves the cost outright.
          <TowerCanvas
            multiplier={g.multiplier}
            phase={g.phase}
            observeRef={wrapRef}
            dprCap={1}
            fpsCap={30}
          />
        )}
      </div>
      <div className={styles.ascVignette} aria-hidden="true" />

      {/* the acts, stacked as altitudes the camera flies through */}
      <div ref={wrapRef} className={styles.acts}>
        {/* ── ALTITUDE 00 · LA BASE ────────────────────────────────────
               The plaza at the foot of the monument. This act does not
               compete with the climb above it — it SETS IT UP: the same
               eyebrow / meta / hairline grammar the chapters use, an
               elevator indicator carrying every altitude you are about to
               fly through, an altitude readout parked at 000 M that starts
               moving on the first wheel notch, and a live window on the
               room (round, players, phase) so it reads as a place, not a
               poster. Nothing here is decoration: every instrument is wired
               to the same scroll number that drives the camera. ────────── */}
        <section id="base" className={`${styles.act} ${styles.actHero}`}>
          <div ref={frameRef} className={styles.baseFrame}>
            {/* the plaza you are standing on — a warm floor-bounce rising off
                the ground so the base is a PLACE even while the round is cold
                and the pillar above it is unlit */}
            <span className={styles.basePlaza} aria-hidden="true" />
            <span className={styles.baseGhost} aria-hidden="true">00</span>

            {/* the datum line — chapter grammar, established at altitude zero */}
            <div className={styles.baseHead}>
              <span className={`pp-eyebrow ${styles.actAlt}`}>ALTITUDE 00 · LA BASE</span>
              {/* THE LIVE STRIP. Three presentations, never a dash:
                    live      → the room's real round / heads / last crash
                    connecting→ the same instrument, shimmering (a skeleton
                                reads as "loading", a "—" reads as "broken")
                    offline   → one honest sentence that says what is wrong and
                                what is still true, instead of "HORS LIGHNE"
                                sitting next to three blanks. */}
              <div className={styles.baseLive} data-link={g.link} aria-label="État de la salle en direct">
                <span className={styles.stripLive}>
                  <span className={styles.stripDot} data-on={live ? 'true' : 'false'} data-link={g.link} />
                  {live ? 'EN DIRECT' : waiting ? 'CONNEXION…' : 'SALLE HORS LIGNE'}
                </span>
                <span className={styles.stripDiv} aria-hidden="true" />

                {offline ? (
                  <span className={styles.stripNote}>
                    La table ne répond pas — nous nous reconnectons. L’équité, elle, ne dépend
                    d’aucune connexion : <b>{edgeText}</b> d’avantage maison, chaque tour scellé
                    en SHA-256 avant la première mise.
                  </span>
                ) : (
                  <>
                    <span className={styles.stripItem}>
                      <small>Tour</small>
                      {round ? <b>{round}</b> : <b className={styles.skelVal} aria-label="en attente" />}
                    </span>
                    <span className={styles.stripItem}>
                      <small>En ligne</small>
                      {online ? (
                        <b className={styles.stripGold}>{online}</b>
                      ) : (
                        <b className={styles.skelVal} aria-label="en attente" />
                      )}
                    </span>
                    <span className={styles.stripItem}>
                      <small>Dernier</small>
                      {last != null ? (
                        <b className={styles.stripLast} data-tier={multiplierTier(last)}>
                          {formatMultiplier(last)}
                        </b>
                      ) : (
                        <b className={styles.skelVal} aria-label="en attente" />
                      )}
                    </span>
                    <Badge tone={phase.tone} dot>
                      {phase.label}
                    </Badge>
                  </>
                )}
              </div>
            </div>

            {/* the tape — the room's pulse running across the datum. Real crash
                points only; with none in hand it runs as a skeleton so the
                datum still has a heartbeat and nobody is shown a result that
                never happened. */}
            <div
              className={styles.baseTape}
              data-skeleton={marquee ? undefined : 'true'}
              aria-label={marquee ? 'Multiplicateurs récents' : 'Historique en attente de la salle'}
            >
              <div className={styles.tickerTrack}>
                {marquee
                  ? marquee.map((m, i) => (
                      <span key={i} className={styles.chip} data-tier={multiplierTier(m)}>
                        {formatMultiplier(m)}
                      </span>
                    ))
                  : [...TAPE_SKELETON, ...TAPE_SKELETON].map((w, i) => (
                      <span key={i} className={styles.chipSkel} style={{ width: w }} aria-hidden="true" />
                    ))}
              </div>
            </div>

            <div ref={heroRef} className={styles.baseCopy}>
              {/* HARD RULE: real logo PNG only, never SVG/CSS */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                className={styles.baseLogo}
                // Rendered at min(440px, 78vw). The 788 KB master was ~3x
                // oversized for that box; these derivatives are pixel-identical
                // at every size we actually paint. width/height carry the
                // intrinsic ratio so the hero reserves its box (no CLS).
                src="/brand/logo-horizontal-transparent-w720.png"
                srcSet="/brand/logo-horizontal-transparent-w720.png 720w, /brand/logo-horizontal-transparent-w1120.png 1120w"
                sizes="(max-width: 668px) 78vw, 440px"
                width={1641}
                height={552}
                alt="PillarPayout"
                // LCP candidate — never lazy.
                fetchPriority="high"
                decoding="async"
              />
              <h1 className={styles.baseTitle}>
                Misez. Regardez le pilier monter.
                <br />
                <span className="pp-gold-text">Encaissez avant la chute.</span>
              </h1>
              <p className={styles.baseLede}>
                Vous êtes sur la place, au pied du pilier. Défilez — la caméra décolle
                et monte la tour avec vous.
              </p>
              <div className={styles.ctas}>
                <Link href="/play" className={`pp-btn pp-btn--gold pp-btn--lg ${styles.ctaEnter}`}>
                  ENTRER →
                </Link>
                <a href="#temps-reel" className="pp-btn pp-btn--ghost pp-btn--lg">
                  Comment ça marche
                </a>
              </div>
            </div>

            {/* THE ELEVATOR INDICATOR — the whole ascent, before the first step.
                --asc is the camera's own progress, so the marker and the metre
                readout are not a metaphor: they are the flight. */}
            <div className={styles.ladder} aria-hidden="true">
              <div className={styles.ladderRail}>
                <span className={styles.ladderFill} />
                <ol className={styles.ladderList}>
                  {ALTITUDES.map((a, i) => (
                    <li key={a.n} className={styles.ladderStep} style={{ '--i': i }}>
                      <i className={styles.ladderTick} />
                      <b>{a.n}</b>
                      <small>{a.label}</small>
                    </li>
                  ))}
                </ol>
                <span className={styles.ladderMark} />
              </div>
              <div className={styles.ladderRead}>
                <span className={styles.ladderVal}>
                  <b data-alt-m>000</b>
                  <i>M</i>
                </span>
                {/* the destination. The leading word is dropped on phones (see
                    .ladderReadWord) so the summit target itself always fits. */}
                <small>
                  <span className={styles.ladderReadWord}>ALTITUDE · </span>SOMMET {TOWER_M} M
                </small>
              </div>
            </div>

            {/* the climb affordance — a rail with light travelling UP it */}
            <a
              href="#temps-reel"
              ref={cueRef}
              className={styles.climbCue}
              // The single most important pixel on the base screen. It is not a
              // .pp-btn, so it opts into the install bar's collision guard by
              // hand — see components/InstallPrompt.jsx.
              data-install-guard
              aria-label="Monter vers l’altitude 01, temps réel"
            >
              <span className={styles.climbRail} aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <span className={styles.climbText}>
                <b>
                  MONTER
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="m6 15 6-6 6 6" />
                  </svg>
                </b>
                <small>PROCHAINE ALTITUDE 01 · TEMPS RÉEL</small>
              </span>
            </a>
          </div>
        </section>

        {/* ── MID · TEMPS RÉEL — (c) word masks + block reveals ────────── */}
        <section id="temps-reel" className={styles.act} data-enter>
          <div className={`${styles.actInner} ${styles.actLeft}`}>
            <span className={`pp-eyebrow ${styles.actAlt} ${styles.en}`} style={{ '--d': 0 }}>
              ALTITUDE 01 · TEMPS RÉEL
            </span>
            <h2 className={styles.actTitle}>
              <Words text="Une seule salle." from={0} />
              <br />
              <Words text="Un seul pilier." from={3} />{' '}
              <Words text="Le même instant." className="pp-gold-text" from={6} />
            </h2>
            <p className={`${styles.actSub} ${styles.en}`} style={{ '--d': 0.2 }}>
              Chaque joueur voit le pilier monter à la milliseconde près, diffusé par WebSocket.
              Pas de rediffusion, pas de décalage — la même vérité, au même moment, pour toute la
              salle.{' '}
              {live
                ? 'La tour derrière vous est en train de jouer, maintenant.'
                : 'Ouvrez la table : vous rejoignez le tour déjà en cours, jamais une rediffusion.'}
            </p>
            {/* Live proof when the room answers; two facts that are true with or
                without a socket when it doesn't. Never a dash under a label. */}
            <div className={`${styles.actProof} ${styles.en}`} style={{ '--d': 0.3 }}>
              {live ? (
                <>
                  <span className={styles.proofStat}>
                    <b className={styles.stripGold}>{online}</b>
                    <small>{g.connectedPlayers > 1 ? 'joueurs' : 'joueur'} en ligne</small>
                  </span>
                  <span className={styles.proofStat}>
                    <b>{round}</b>
                    <small>tour en cours</small>
                  </span>
                  <span className={styles.proofStat}>
                    <Badge tone={phase.tone} dot>{phase.label}</Badge>
                  </span>
                </>
              ) : (
                <>
                  <span className={styles.proofStat}>
                    <b className={styles.stripGold}>1</b>
                    <small>salle unique, pour tout le monde</small>
                  </span>
                  <span className={styles.proofStat}>
                    <b>SHA-256</b>
                    <small>scellé avant chaque mise</small>
                  </span>
                  <span className={styles.proofStat}>
                    <Badge tone={waiting ? 'gold' : 'plain'} dot>
                      {waiting ? 'CONNEXION À LA SALLE…' : 'CHIFFRES EN DIRECT INDISPONIBLES'}
                    </Badge>
                  </span>
                </>
              )}
            </div>
          </div>
        </section>

        {/* ── (b) THE PINNED CHAPTER — stage holds, panels swap in place ─ */}
        <section id="protocole" ref={pinRef} className={styles.chapScene} data-enter>
          <div className={styles.chapSticky}>
            <span className={styles.chapGhost} aria-hidden="true">
              PROTOCOLE
            </span>
            <div className={styles.chapStage}>
              <div className={styles.chapHead}>
                <span className={`pp-eyebrow ${styles.actAlt}`}>ALTITUDE 02 · LE PROTOCOLE</span>
                <span className={styles.chapMeta} aria-hidden="true">
                  <b data-pin-label="ENGAGEMENT|ASCENSION|RÉVÉLATION">ENGAGEMENT</b>
                  <i>/</i>
                  <span className={styles.chapCounter}>
                    <b data-pin-counter>01</b>
                    <i>—</i>
                    <span>{String(CHAPTER.length).padStart(2, '0')}</span>
                  </span>
                </span>
              </div>

              <div className={styles.chapDeck}>
                {CHAPTER.map((c, i) => (
                  <article
                    key={c.n}
                    className={styles.chapCard}
                    style={{ '--s': c.s, '--e': c.e, '--i': i }}
                  >
                    <span className={styles.chapNum}>{c.n}</span>
                    <div className={styles.chapBody}>
                      <h3 className={styles.chapTitle}>{c.title}</h3>
                      <p className={styles.chapText}>{c.text}</p>
                      <span className={styles.chapStat}>
                        <b>{c.stat}</b>
                        <small>{c.statLabel}</small>
                      </span>
                    </div>
                  </article>
                ))}
              </div>

              <div className={styles.chapRail} aria-hidden="true">
                <span className={styles.chapRailFill} />
                {CHAPTER.map((c, i) => (
                  <span key={c.n} className={styles.chapTick} style={{ '--i': i, '--s': c.s }} />
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* ── HIGHER · ÉQUITÉ PROUVABLE — (c) scrubbed count-ups ───────── */}
        <section id="equite" className={styles.act} data-enter>
          <div className={`${styles.actInner} ${styles.actRight}`}>
            <span className={`pp-eyebrow ${styles.actAlt} ${styles.en}`} style={{ '--d': 0 }}>
              ALTITUDE 03 · ÉQUITÉ PROUVABLE
            </span>
            <h2 className={styles.actTitle}>
              <Words text="Ne nous croyez pas." from={0} />
              <br />
              <Words text="Vérifiez." className="pp-gold-text" from={4} />
            </h2>
            <p className={`${styles.actSub} ${styles.en}`} style={{ '--d': 0.2 }}>
              Chaque tour est verrouillé par cryptographie avant votre mise. Après la chute, tout
              est révélé — recalculez le point de crash et confirmez qu’il n’a jamais été touché.
            </p>

            <div className={`${styles.verifier} ${styles.en}`} style={{ '--d': 0.3 }}>
              <div className={styles.verifierHead}>
                <span className={styles.verifierDot} data-on={live ? 'true' : 'false'} />
                <span>{round ? `Graine engagée · tour ${round}` : 'Graine engagée · chaque tour, avant la 1re mise'}</span>
              </div>
              <code className={styles.verifierHash} data-pending={seedShort ? undefined : 'true'}>
                {seedShort ||
                  (offline
                    ? 'Engagement publié à l’ouverture de chaque tour'
                    : 'Commit SHA-256 en attente…')}
              </code>
              {/* PUBLISHED FACTS, not readings. The edge and the redistribution
                  are constants of the engine, so they are plain text — they
                  render in the SSR HTML, before any socket, on any device. The
                  scroll count-up used to own this node and left it at "—" (and
                  at 0.0% once you scrolled past): a published number that reads
                  as blank is worse than no number at all. */}
              <div className={styles.verifierFacts}>
                <span>
                  <small>Avantage maison</small>
                  <b className={styles.factGold}>{edgeText}</b>
                </span>
                <span>
                  <small>{avg ? 'Multiplicateur moyen' : 'Redistribution joueurs'}</small>
                  <b>{avg ? formatMultiplier(avg) : rtpText}</b>
                </span>
                <span>
                  <small>Engagement</small>
                  <b>SHA-256</b>
                </span>
              </div>
              <button type="button" className={`pp-btn pp-btn--ghost ${styles.verifierBtn}`} onClick={() => setFairOpen(true)}>
                Comment vérifier un tour →
              </button>
            </div>
          </div>
        </section>

        {/* ── (d) THE HORIZONTAL RUN — the page scrolls DOWN, the salle
               travels SIDEWAYS. One track, one transform. ─────────────── */}
        <section
          id="preuves"
          ref={horizRef}
          className={styles.hScene}
          data-enter
          data-count-driver="hx"
        >
          <div className={styles.hSticky}>
            <div ref={trackRef} className={styles.hTrack}>
              {TRAVERSE.map((p, i) =>
                p.kind === 'lead' ? (
                  <article key="lead" className={`${styles.hPanel} ${styles.hLead}`} style={{ '--i': i }}>
                    <span className={`pp-eyebrow ${styles.actAlt}`}>{p.eyebrow}</span>
                    <h2 className={styles.hLeadTitle}>
                      {p.title}
                      <br />
                      <span className="pp-gold-text">{p.gold}</span>
                    </h2>
                    <p className={styles.hLeadText}>
                      {p.text}
                      <span className={styles.hLeadWide}> {p.wide}</span>
                    </p>
                    <span className={styles.hArrow} aria-hidden="true">
                      ————→
                    </span>
                  </article>
                ) : p.kind === 'board' ? (
                  <article key="board" className={`${styles.hPanel} ${styles.hBoard}`} style={{ '--i': i }}>
                    <span className={`pp-eyebrow ${styles.actAlt}`}>LA SALLE, EN CHIFFRES</span>
                    {/* Two published constants that are ALWAYS true (rendered as
                        plain text — a scroll-driven count-up rests at 0 outside
                        its range, which turned "10 %" into "0,0 %" and "—"),
                        then two live figures that only appear when the socket
                        can actually vouch for them. Nothing here is invented and
                        nothing here is blank. */}
                    <div className={styles.hBoardGrid}>
                      <span>
                        <b>{edgeText}</b>
                        <small>avantage maison publié</small>
                      </span>
                      <span>
                        <b>{rtpText}</b>
                        <small>redistribué aux joueurs</small>
                      </span>
                      {live && realHistory ? (
                        <span>
                          <b>{formatNumber(realHistory.length)}</b>
                          <small>{realHistory.length > 1 ? 'tours observés' : 'tour observé'} à l’instant</small>
                        </span>
                      ) : (
                        <span>
                          <b>SHA-256</b>
                          <small>engagement avant chaque tour</small>
                        </span>
                      )}
                      {live ? (
                        <span>
                          <b>{formatNumber(g.connectedPlayers)}</b>
                          <small>{g.connectedPlayers > 1 ? 'joueurs' : 'joueur'} en ligne</small>
                        </span>
                      ) : (
                        <span>
                          <b>1</b>
                          <small>salle unique, un seul tour</small>
                        </span>
                      )}
                    </div>
                    <Link href="/play" className={`pp-btn pp-btn--gold ${styles.hBoardCta}`}>
                      ENTRER →
                    </Link>
                  </article>
                ) : (
                  <article key={p.title} className={styles.hPanel} style={{ '--i': i }}>
                    <span className={styles.hPanelNum}>{p.n}</span>
                    <span className={styles.hPanelIcon}>{p.icon}</span>
                    <h3 className={styles.hPanelTitle}>{p.title}</h3>
                    <p className={styles.hPanelText}>{p.text}</p>
                  </article>
                )
              )}
            </div>
            <div className={styles.hRail} aria-hidden="true">
              <span className={styles.hRailFill} />
            </div>
          </div>
        </section>

        {/* ── NEAR-SUMMIT · COMMUNAUTÉ ────────────────────────────────── */}
        <section id="communaute" className={styles.act} data-enter>
          <div className={`${styles.actInner} ${styles.actLeft}`}>
            <span className={`pp-eyebrow ${styles.actAlt} ${styles.en}`} style={{ '--d': 0 }}>
              ALTITUDE 05 · COMMUNAUTÉ
            </span>
            <h2 className={styles.actTitle}>
              <Words text="Voyez qui encaisse." from={0} />
              <br />
              <Words text="Et qui reste trop longtemps." className="pp-gold-text" from={3} />
            </h2>
            <p className={`${styles.actSub} ${styles.en}`} style={{ '--d': 0.2 }}>
              Chat en direct, flux des mises et des retraits. Le sang-froid des autres devient
              votre repère — et votre avertissement. Vous montez ensemble ; vous tombez seul.
            </p>
            {/* Real piliers only. With none in hand, say what the row will hold
                rather than parading eight invented crash points. */}
            <div className={`${styles.communityChips} ${styles.en}`} style={{ '--d': 0.3 }} aria-label="Derniers piliers">
              {realHistory ? (
                realHistory.slice(0, 8).map((m, i) => (
                  <span key={i} className={styles.chip} data-tier={multiplierTier(m)}>
                    {formatMultiplier(m)}
                  </span>
                ))
              ) : (
                <span className={styles.chipsNote}>
                  Les huit derniers piliers de la salle s’affichent ici, en direct, dès que la table
                  répond — et intégralement sur la table de jeu.
                </span>
              )}
            </div>
          </div>
        </section>

        {/* ── SUMMIT · ENTER ──────────────────────────────────────────── */}
        <section className={`${styles.act} ${styles.actSummit}`} data-enter>
          <div className={`${styles.actInner} ${styles.summitInner}`}>
            <span className={`pp-eyebrow ${styles.actAlt} ${styles.en}`} style={{ '--d': 0 }}>
              LE SOMMET
            </span>
            <h2 className={styles.summitTitle}>
              <Words text="Vous êtes arrivé au sommet." from={0} />
              <br />
              <Words text="Maintenant, jouez." className="pp-gold-text" from={5} />
            </h2>
            <p className={`${styles.actSub} ${styles.en}`} style={{ '--d': 0.24 }}>
              La même tour. La même seconde. Le même choix : encaisser, ou monter encore.
            </p>
            <Link
              href="/play"
              className={`pp-btn pp-btn--gold pp-btn--lg ${styles.summitCta} ${styles.en}`}
              style={{ '--d': 0.34 }}
            >
              ENTRER →
            </Link>
            <a href="#equite" className={`${styles.summitLink} ${styles.en}`} style={{ '--d': 0.4 }}>
              Revoir comment ça marche
            </a>
          </div>
        </section>
      </div>

      {/* grounded footer content — opaque, so the flight ends here */}
      <div className={styles.grounded}>
        <section className={styles.band}>
          <div className={styles.bandInner}>
            <Reveal variant="pp-reveal--scale" className="pp-panel pp-panel--pad">
              {installCard}
            </Reveal>
          </div>
        </section>
      </div>

      {verifyModal}
    </main>
  );
}
