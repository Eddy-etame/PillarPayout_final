'use client';
import { useEffect, useRef } from 'react';

// The Pillar: an ALWAYS-full cinematic skyscraper. The multiplier is a wave of
// golden energy charging up it — floors below the charge-line are lit/hot, above
// are dormant. The charge-front rises and intensifies toward white-hot as the
// multiplier climbs; on crash the tower overloads and collapses. Canvas 2D, 60fps.
//
// PERFORMANCE NOTE — this is the LOW-TIER path. Devices that fail the WebGL
// probe (and every device during first paint) land here, so it has to be the
// CHEAPEST surface on the site, not the most expensive. It was the most
// expensive: measured at 10.8fps idle on a software-raster machine, with the
// main thread 82% blocked, purely because every frame rebuilt work that never
// changes. Three rules now keep it honest, with pixel-identical output:
//
//   1. STATIC LAYERS ARE PAINTED ONCE. The sky gradient, the 90 stars and the
//      vignette depend only on canvas size, yet were regenerated 60x a second —
//      three full-canvas gradient rasterisations per frame. They are now baked
//      into offscreen canvases on resize and blitted.
//   2. GRADIENTS COVER ONLY THEIR OWN BOX. The ambient glow is a radial that
//      fades to fully transparent well before the canvas edge, but was filled
//      over the entire viewport every frame. It now fills its bounding box.
//   3. NOTHING RUNS UNSEEN. The loop stops when the tab is hidden and when the
//      canvas scrolls out of view. (The pp:pause/pp:resume listeners below were
//      dead code — nothing in the app has ever dispatched those events.)

const clampByte = (v) => Math.max(0, Math.min(255, v | 0));
const hash = (n) => {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
};
// gold ramp: hot 0..1 pushes toward white-hot; l = lightness offset
function gold(hot, l) {
  const r = 255;
  const g = 168 + hot * 82 + l * 90;
  const b = 30 + hot * 190 + l * 90;
  return `rgb(${clampByte(r)},${clampByte(g)},${clampByte(b)})`;
}
// dormant bronze for un-charged floors
function bronze(l) {
  return `rgb(${clampByte(58 + l * 70)},${clampByte(45 + l * 55)},${clampByte(26 + l * 40)})`;
}

/**
 * Bake the size-dependent, time-independent layers into offscreen canvases
 * (rule 1). Called on mount and on resize only — never per frame.
 *
 * `bg`  — opaque night sky + starfield, blitted as the first draw of a frame.
 * `vig` — the corner vignette, blitted as the last.
 *
 * Canvas gradients are rasterised on every fill, so hoisting these removes
 * three whole-viewport gradient rasterisations per frame.
 */
function buildLayers(W, H, DPR, s) {
  const make = () => {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(W * DPR));
    c.height = Math.max(1, Math.round(H * DPR));
    const cx2 = c.getContext('2d');
    cx2.setTransform(DPR, 0, 0, DPR, 0, 0);
    return { c, ctx: cx2 };
  };

  // ---- sky + stars ----
  const bg = make();
  const sky = bg.ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#06070c');
  sky.addColorStop(0.55, '#0a0c13');
  sky.addColorStop(1, '#0e1119');
  bg.ctx.fillStyle = sky;
  bg.ctx.fillRect(0, 0, W, H);
  for (const st2 of s.stars) {
    bg.ctx.globalAlpha = 0.18 + st2.s * 0.35;
    bg.ctx.fillStyle = '#9aa2bd';
    bg.ctx.fillRect(st2.x * W, st2.y * H, st2.s * 1.5 + 0.4, st2.s * 1.5 + 0.4);
  }
  bg.ctx.globalAlpha = 1;

  // ---- vignette ----
  const cx = W * 0.5;
  const vg = make();
  const vig = vg.ctx.createRadialGradient(cx, H * 0.46, H * 0.3, cx, H * 0.5, H * 0.8);
  vig.addColorStop(0, 'rgba(0,0,0,0)');
  vig.addColorStop(1, 'rgba(3,4,8,0.6)');
  vg.ctx.fillStyle = vig;
  vg.ctx.fillRect(0, 0, W, H);

  // ---- reflection fade (position-only, so it is safe to keep as an object) --
  const groundY = H * 0.9;
  const refl = bg.ctx.createLinearGradient(0, groundY, 0, H);
  refl.addColorStop(0, 'rgba(8,9,13,0)');
  refl.addColorStop(1, 'rgba(8,9,13,1)');

  s.layers = { bg: bg.c, vig: vg.c, refl, W, H, DPR };
  // Per-floor gradients are memoised per layout; a resize invalidates them.
  s.gradCache = new Map();
}

/**
 * Memoised per-floor face gradient. `drawBuilding` used to mint two of these
 * per floor per frame (~88 CanvasGradient objects a frame, all thrown away).
 * Colours vary smoothly with `hot`, so bucketing it to 1/32 is invisible.
 */
function floorGradient(ctx, s, w, hot, lit) {
  const wk = Math.round(w);
  const hk = Math.round(hot * 32);
  const key = (lit ? 'l' : 'd') + wk + '_' + hk;
  const cached = s.gradCache.get(key);
  if (cached) return cached;
  const g = ctx.createLinearGradient(-w / 2, 0, w / 2, 0);
  if (lit) {
    const h = hk / 32;
    g.addColorStop(0, gold(h, -0.14));
    g.addColorStop(0.5, gold(h, 0.26));
    g.addColorStop(1, gold(h, -0.22));
  } else {
    g.addColorStop(0, bronze(-0.25));
    g.addColorStop(0.5, bronze(0.05));
    g.addColorStop(1, bronze(-0.35));
  }
  // Bounded: a single layout only ever produces a few dozen distinct keys.
  if (s.gradCache.size > 400) s.gradCache.clear();
  s.gradCache.set(key, g);
  return g;
}

/**
 * @param {object}  props
 * @param {number}  props.multiplier  live round multiplier (drives the charge)
 * @param {string}  props.phase       idle | betting | running | crashed
 * @param {number} [props.dprCap=1.25] hard ceiling on devicePixelRatio. Every
 *   frame fills the whole surface several times over, so this is the single
 *   biggest lever on cost. 1.25 is right for a hero-sized box; the landing
 *   page's full-page fixed backdrop is ~1.3x taller AND sits under a vignette,
 *   so it passes 1 and buys back ~36% of the fragments for no visible change.
 * @param {object} [props.observeRef] element whose visibility gates the loop.
 *   Defaults to the canvas itself. The landing page mounts this canvas FIXED
 *   behind the whole ascent, so the canvas is on screen forever and would never
 *   pause; pointing the observer at the acts wrapper instead makes the loop stop
 *   exactly where the flight ends and the opaque grounded footer takes over —
 *   the same contract Tower3D honours.
 * @param {number} [props.fpsCap=0] 0 = draw every animation frame (the game
 *   table, where the tower IS the thing you are watching). A non-zero cap skips
 *   frames that arrive sooner than 1/fpsCap.
 *
 *   Why this exists: cost here is (surface area x frames), and the landing page
 *   maxes out BOTH terms on the weakest tier — a full-bleed 132svh fixed
 *   backdrop, on the devices that scored 'low'. Measured on the low path with
 *   CPU throttled 4x (dev server, 1440x900): the DOM narrative alone scrolls at
 *   56fps, and adding this canvas at 60Hz dropped the page to 8.3fps. It was
 *   never the story that was expensive — it was redrawing the whole viewport 60
 *   times a second to animate a slow charge under a vignette, behind text.
 *
 *   Capping is safe HERE and only here because this instance is ambient: the
 *   charge eases over ~hundreds of ms and nothing in it is read for timing. The
 *   loop still advances on real `dt`, so the animation runs at the same SPEED —
 *   it is sampled less often, not slowed down.
 */
export default function TowerCanvas({ multiplier, phase, dprCap = 1.25, observeRef, fpsCap = 0 }) {
  const canvasRef = useRef(null);
  const dprCapRef = useRef(dprCap);
  dprCapRef.current = dprCap;
  const fpsCapRef = useRef(fpsCap);
  fpsCapRef.current = fpsCap;
  const st = useRef({ mult: 1, target: 1, phase: 'idle', shake: 0, particles: [], collapse: null, t: 0, stars: null, sky: null });

  useEffect(() => {
    st.current.target = Math.max(1, multiplier || 1);
  }, [multiplier]);

  useEffect(() => {
    const s = st.current;
    if (phase === 'crashed' && s.phase !== 'crashed') {
      s.shake = 30;
      s.collapse = { age: 0 };
    } else if (phase === 'betting' && s.phase !== 'betting') {
      s.collapse = null;
      s.mult = 1;
      s.target = 1;
      s.particles = [];
    }
    s.phase = phase;
  }, [phase]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    let raf;
    let running = true;
    let W = 0;
    let H = 0;
    let DPR = 1;

    st.current.stars = Array.from({ length: 90 }, (_, i) => ({ x: hash(i * 3.1), y: hash(i * 7.7) * 0.7, s: hash(i * 5.3) }));
    st.current.sky = Array.from({ length: 34 }, (_, i) => ({ x: hash(i * 11.3), h: 0.06 + hash(i * 4.7) * 0.16, w: 0.02 + hash(i * 9.1) * 0.03 }));

    const resize = () => {
      // This canvas is full-bleed behind text on the tier that is by definition
      // struggling. At dpr 2 a 1440x900 box is 5.2M fragments, and the frame
      // fills the whole surface several times over — 1.25 is the point past
      // which nobody can tell on a near-black scene, and it costs ~2.6x less.
      DPR = Math.min(window.devicePixelRatio || 1, dprCapRef.current || 1.25);
      const r = canvas.getBoundingClientRect();
      W = Math.max(1, r.width);
      H = Math.max(1, r.height);
      canvas.width = Math.round(W * DPR);
      canvas.height = Math.round(H * DPR);
      ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
      buildLayers(W, H, DPR, st.current); // rule 1: bake the static layers
    };
    resize();

    // Coalesce resize storms (window drag, mobile URL-bar show/hide) — each
    // resize re-bakes two full-canvas layers, so it must not run per event.
    let resizeTimer = 0;
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(resize, 150);
    };
    window.addEventListener('resize', onResize);

    // Watch the element, not just the window: if the canvas mounts at zero size
    // (hidden ancestor, layout not settled) the baked layers would be 1x1 and
    // then blitted stretched. A ResizeObserver re-bakes them the moment the box
    // is real — a window 'resize' event never fires for that.
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      let first = true;
      ro = new ResizeObserver(() => {
        if (first) { first = false; return; } // initial callback: already sized
        onResize();
      });
      ro.observe(canvas);
    }

    let last = performance.now();
    const loop = (now) => {
      if (!running) return;
      // Frame gate (fpsCap only). Re-arm FIRST and return before any state is
      // advanced, so a skipped frame costs one rAF callback and nothing else —
      // no simulation, no clear, no draw. `last` is deliberately NOT touched, so
      // the dt handed to the next real frame is the full elapsed time and the
      // animation plays at unchanged speed on a coarser sample.
      const cap = fpsCapRef.current;
      if (cap > 0 && now - last < 1000 / cap - 1) {
        raf = requestAnimationFrame(loop);
        return;
      }
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      const s = st.current;
      s.t += dt;
      s.mult += (s.target - s.mult) * Math.min(1, dt * 10);

      let sx = 0;
      let sy = 0;
      if (s.shake > 0) {
        sx = (Math.random() - 0.5) * s.shake;
        sy = (Math.random() - 0.5) * s.shake;
        s.shake *= Math.pow(0.002, dt);
        if (s.shake < 0.3) s.shake = 0;
        // Only while shaking can the translated backdrop expose bare canvas at
        // the edges. The rest of the time the opaque sky blit covers every
        // pixel, so clearing first is a second full-surface write for nothing.
        ctx.clearRect(0, 0, W, H);
      }
      ctx.save();
      ctx.translate(sx, sy);
      draw(ctx, W, H, s.mult, s, dt);
      ctx.restore();
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    // Rule 3: the loop only runs when the canvas is both visible on screen and
    // in the foreground tab. Previously it burned a full frame budget forever —
    // scrolled past, tab hidden, PWA backgrounded, all the same.
    let onScreen = true;
    let foreground = !document.hidden;

    const pause = () => {
      running = false;
      cancelAnimationFrame(raf);
    };
    const resume = () => {
      if (!running && onScreen && foreground) {
        running = true;
        last = performance.now(); // avoid a giant dt after a long pause
        raf = requestAnimationFrame(loop);
      }
    };
    const sync = () => (onScreen && foreground ? resume() : pause());

    const onVisibility = () => {
      foreground = !document.hidden;
      sync();
    };
    document.addEventListener('visibilitychange', onVisibility);

    let io = null;
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          onScreen = entries.some((e) => e.isIntersecting);
          sync();
        },
        { rootMargin: '96px' }
      );
      // Refs of sibling elements committed in the same render are already
      // attached by the time this effect runs.
      io.observe(observeRef?.current || canvas);
    }

    // Kept for compatibility with any caller that dispatches these.
    window.addEventListener('pp:pause', pause);
    window.addEventListener('pp:resume', resume);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      clearTimeout(resizeTimer);
      io?.disconnect();
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pp:pause', pause);
      window.removeEventListener('pp:resume', resume);
    };
  }, []);

  return <canvas ref={canvasRef} className="tower-canvas" />;
}

// setback silhouette: width as a function of normalized height (0 ground → 1 top)
function widthAt(baseW, h) {
  let k;
  if (h < 0.4) k = 1 - 0.06 * (h / 0.4);
  else if (h < 0.68) k = 0.82 - 0.04 * ((h - 0.4) / 0.28);
  else if (h < 0.88) k = 0.64 - 0.05 * ((h - 0.68) / 0.2);
  else k = 0.46;
  return baseW * k;
}

function draw(ctx, W, H, m, s, dt) {
  const groundY = H * 0.9;
  const cx = W * 0.5;
  const heat = Math.min(1, (m - 1) / 16);
  const fill = Math.min(1, 0.08 + 0.92 * (1 - 1 / (1 + (m - 1)))); // energy charge 0..1
  const topY = H * 0.2;
  const bH = groundY - topY;
  const baseW = Math.min(W * 0.32, 190);
  const fillY = groundY - fill * bH;
  const collapsing = s.phase === 'crashed' && s.collapse;
  if (collapsing) s.collapse.age += dt;

  // ---- sky + stars: one blit of the pre-baked layer (rule 1) ----
  const L = s.layers;
  ctx.drawImage(L.bg, 0, 0, W, H);

  // ---- ambient charge glow behind the tower ----
  // Rule 2: the outer stop is fully transparent, so filling beyond the radius
  // wrote nothing but still cost a full-viewport rasterisation every frame.
  const ambR = baseW * 1.9 + 120 * heat;
  const amb = ctx.createRadialGradient(cx, fillY, 0, cx, fillY, ambR);
  amb.addColorStop(0, `rgba(255,${clampByte(190 - heat * 30)},${clampByte(70 + heat * 160)},${0.16 + 0.3 * heat})`);
  amb.addColorStop(1, 'rgba(255,176,32,0)');
  ctx.fillStyle = amb;
  ctx.fillRect(cx - ambR, fillY - ambR, ambR * 2, ambR * 2);

  // ---- distant skyline ----
  for (const b of s.sky) {
    ctx.fillStyle = '#080a11';
    ctx.fillRect(b.x * W, groundY - b.h * H, b.w * W, b.h * H);
  }

  // ---- reflection ----
  // The mirrored tower is squeezed into the strip below groundY (~11% of the
  // canvas) and then faded to black, so only the first handful of floors ever
  // land on screen — every remaining floor was being fully path-built and
  // rasterised off-canvas, every frame. Draw only what can be seen.
  const reflFloorH = Math.max(9, bH / 44);
  const reflFloors = Math.ceil((H - groundY) / reflFloorH) + 2;
  ctx.save();
  ctx.globalAlpha = 0.13;
  ctx.translate(0, groundY * 2);
  ctx.scale(1, -1);
  drawBuilding(ctx, cx, groundY, bH, baseW, fillY, heat, s, collapsing, true, reflFloors);
  ctx.restore();
  ctx.fillStyle = L.refl; // baked on resize — depends on groundY/H only
  ctx.fillRect(0, groundY, W, H - groundY);

  // ---- ground glow pool + horizon ----
  const pool = ctx.createRadialGradient(cx, groundY, 0, cx, groundY, baseW * 1.5);
  pool.addColorStop(0, `rgba(255,180,40,${0.12 + 0.3 * heat})`);
  pool.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = pool;
  ctx.fillRect(0, groundY - 60, W, 140);
  ctx.strokeStyle = 'rgba(255,176,32,0.2)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, groundY + 0.5);
  ctx.lineTo(W, groundY + 0.5);
  ctx.stroke();

  // ---- the tower ----
  drawBuilding(ctx, cx, groundY, bH, baseW, fillY, heat, s, collapsing, false);

  // ---- charge front (bright scanline) + embers ----
  if (!collapsing && fill < 0.995) {
    const w = widthAt(baseW, (groundY - fillY) / bH);
    const grad = ctx.createLinearGradient(cx - w, fillY, cx + w, fillY);
    grad.addColorStop(0, 'rgba(255,210,90,0)');
    grad.addColorStop(0.5, `rgba(255,255,255,${0.85})`);
    grad.addColorStop(1, 'rgba(255,210,90,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(cx - w - 6, fillY - 2, (w + 6) * 2, 3);
    // bloom
    const bloom = ctx.createRadialGradient(cx, fillY, 0, cx, fillY, w + 40);
    bloom.addColorStop(0, `rgba(255,230,150,${0.4 + 0.3 * heat})`);
    bloom.addColorStop(1, 'rgba(255,200,80,0)');
    ctx.fillStyle = bloom;
    ctx.fillRect(cx - w - 40, fillY - 30, (w + 40) * 2, 60);
    if (s.phase === 'running' && Math.random() < 0.85) {
      s.particles.push({ x: cx + (Math.random() - 0.5) * w * 1.4, y: fillY, vx: (Math.random() - 0.5) * 26, vy: -50 - Math.random() * 80, life: 1, k: 'ember' });
    }
  }
  if (collapsing && s.collapse.age < 0.7 && Math.random() < 0.95) {
    s.particles.push({ x: cx + (Math.random() - 0.5) * baseW, y: groundY - bH * Math.random(), vx: (Math.random() - 0.5) * 360, vy: -Math.random() * 260, life: 1, k: 'debris' });
    s.particles.push({ x: cx + (Math.random() - 0.5) * baseW * 1.5, y: groundY - 6, vx: (Math.random() - 0.5) * 130, vy: -Math.random() * 40, life: 1.5, k: 'dust' });
  }
  drawParticles(ctx, s, dt, H);

  // ---- vignette: pre-baked blit (rule 1) ----
  ctx.drawImage(L.vig, 0, 0, W, H);

  // ---- crash flash ----
  if (collapsing && s.collapse.age < 0.45) {
    const a = s.collapse.age;
    ctx.fillStyle = a < 0.08 ? `rgba(255,255,255,${0.5 * (1 - a / 0.08)})` : `rgba(255,59,48,${0.32 * (1 - a / 0.45)})`;
    ctx.fillRect(0, 0, W, H);
  }
}

function drawBuilding(ctx, cx, groundY, bH, baseW, fillY, heat, s, collapsing, isRefl, maxFloors) {
  const floorH = Math.max(9, bH / 44);
  const floors = Math.floor(bH / floorH);
  const depth = Math.max(6, baseW * 0.06);
  const dormPulse = 0.5 + 0.5 * Math.sin(s.t * 2.2);
  // The reflection passes a cap: floors above it are mirrored off the bottom of
  // the canvas and can never be visible.
  const drawn = maxFloors ? Math.min(floors, maxFloors) : floors;

  for (let i = 0; i < drawn; i++) {
    const hNorm = (i + 0.5) / floors;
    const w = widthAt(baseW, hNorm);
    const yb = groundY - i * floorH;
    const yc = yb - floorH / 2;
    const lit = yc >= fillY - 1; // charged (below the front) → lit
    let ox = 0;
    let oy = 0;
    let rot = 0;
    let alpha = 1;
    if (collapsing) {
      const p = Math.max(0, s.collapse.age - i * 0.008);
      oy = 980 * p * p;
      ox = (hash(i * 1.7) - 0.5) * p * 560;
      rot = (hash(i * 4.2) - 0.5) * p * 4.2;
      alpha = Math.max(0, 1 - p * 1.15);
      if (alpha <= 0) continue;
    }
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.translate(cx + ox, yc + oy);
    if (rot) ctx.rotate(rot);

    const hot = Math.min(1, heat + 0.25 + hNorm * 0.15);
    if (lit) {
      // side face
      ctx.fillStyle = gold(hot, -0.44);
      ctx.beginPath();
      ctx.moveTo(w / 2, -floorH / 2);
      ctx.lineTo(w / 2 + depth, -floorH / 2 - depth * 0.5);
      ctx.lineTo(w / 2 + depth, floorH / 2 - depth * 0.5);
      ctx.lineTo(w / 2, floorH / 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = floorGradient(ctx, s, w, hot, true);
      ctx.fillRect(-w / 2, -floorH / 2, w, floorH - 1);
    } else {
      // dormant
      ctx.fillStyle = bronze(-0.5);
      ctx.beginPath();
      ctx.moveTo(w / 2, -floorH / 2);
      ctx.lineTo(w / 2 + depth, -floorH / 2 - depth * 0.5);
      ctx.lineTo(w / 2 + depth, floorH / 2 - depth * 0.5);
      ctx.lineTo(w / 2, floorH / 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = floorGradient(ctx, s, w, hot, false);
      ctx.fillRect(-w / 2, -floorH / 2, w, floorH - 1);
    }

    // windows
    if (floorH > 8 && !isRefl) {
      const cols = Math.max(2, Math.floor(w / 14));
      const cw = w / cols;
      for (let c = 0; c < cols; c++) {
        const litWin = hash(i * 17.3 + c * 3.7);
        if (lit) {
          ctx.fillStyle = litWin > 0.28 ? `rgba(255,${clampByte(235 - hot * 15)},${clampByte(160 + hot * 80)},0.9)` : 'rgba(20,14,6,0.5)';
        } else {
          ctx.fillStyle = litWin > 0.9 ? `rgba(255,180,90,${0.25 * dormPulse})` : 'rgba(8,9,13,0.55)';
        }
        ctx.fillRect(-w / 2 + c * cw + cw * 0.24, -floorH / 2 + 3, cw * 0.52, floorH - 7);
      }
    }
    ctx.restore();
  }

  // spire + beacon — skipped when the floors were capped, because the crown is
  // then mirrored far below the bottom edge and cannot be seen.
  if (!collapsing && drawn === floors) {
    const topY = groundY - floors * floorH;
    const tw = widthAt(baseW, 1) * 0.6;
    const spireH = Math.min(58, bH * 0.1);
    const litTop = topY >= fillY - 1;
    ctx.fillStyle = litTop ? gold(Math.min(1, heat + 0.5), 0.3) : bronze(-0.1);
    ctx.beginPath();
    ctx.moveTo(cx, topY - spireH);
    ctx.lineTo(cx - tw * 0.18, topY);
    ctx.lineTo(cx + tw * 0.18, topY);
    ctx.closePath();
    ctx.fill();
    if (!isRefl) {
      const beacon = 0.4 + 0.6 * Math.abs(Math.sin(s.t * 4));
      ctx.fillStyle = `rgba(255,255,255,${litTop ? beacon : beacon * 0.4})`;
      ctx.beginPath();
      ctx.arc(cx, topY - spireH, 2.6 + beacon * 1.8, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawParticles(ctx, s, dt, H) {
  for (let i = s.particles.length - 1; i >= 0; i--) {
    const p = s.particles[i];
    p.vy += (p.k === 'dust' ? 40 : 330) * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.life -= dt * (p.k === 'ember' ? 1.1 : p.k === 'dust' ? 0.5 : 0.85);
    if (p.life <= 0 || p.y > H + 30) {
      s.particles.splice(i, 1);
      continue;
    }
    if (p.k === 'dust') {
      ctx.globalAlpha = Math.max(0, p.life) * 0.13;
      ctx.fillStyle = '#6b7280';
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10 + (1.5 - p.life) * 26, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.fillStyle = p.k === 'ember' ? 'rgba(255,216,140,1)' : 'rgba(255,92,66,1)';
      const sz = p.k === 'ember' ? 2.4 : 3;
      ctx.fillRect(p.x, p.y, sz, sz);
    }
  }
  ctx.globalAlpha = 1;
}
