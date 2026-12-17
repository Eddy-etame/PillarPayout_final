'use client';
// ============================================================================
// Tower3D — the crown jewel. A monumental cinematic WebGL skyscraper.
//
// The multiplier is a wave of molten-gold "charge" that rises floor-by-floor up
// a colossal Art-Deco tower; the camera slowly orbits and cranes upward as the
// energy climbs; volumetric god-rays, bloom, embers and a mirror-black plaza
// sell the scale. On crash the tower overloads and physically collapses — floors
// blown apart under gravity, camera shake, red bloom flash.
//
// Driven purely by props { multiplier, phase, crashPoint }. All game logic lives
// in the parent; this is glass only. Adaptive via useDeviceTier so it holds 60fps
// from a flagship down to a budget Android.
//
//   <Tower3D multiplier={g.multiplier} phase={g.phase} crashPoint={g.crashPoint} />
//
// Must be dynamically imported with { ssr:false } — r3f cannot server-render.
// ============================================================================

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Stars } from '@react-three/drei';
import { EffectComposer, Bloom, Vignette } from '@react-three/postprocessing';
import { KernelSize } from 'postprocessing';
import * as THREE from 'three';
import { useDeviceTier } from '@/hooks/useDeviceTier';
import { play } from '@/lib/sound';

// ---------------------------------------------------------------------------
// Tunables
// ---------------------------------------------------------------------------
const GOLD = new THREE.Color('#ffb020');
const GOLD_HOT = new THREE.Color('#ffe6a0');
const WHITE_HOT = new THREE.Color('#fff6e0');
const BRONZE = new THREE.Color('#2a1f14');
const CRASH_RED = new THREE.Color('#ff2a20');
// THE TABLE's dormant floors: cold blue-graphite (the brand's own base colour),
// never black. Gold is energy; graphite is the stone waiting for it.
const DORMANT = new THREE.Color('#5d72a3');
const FLOOR_GAP = 0.16; // gap between stacked floors → horizontal banding

// Scratch colour for composing a floor's per-instance diffuse tint. Module
// scope: it is written and consumed inside a single loop iteration, never held.
const _tint = new THREE.Color();

/**
 * Per-instance emissive.
 *
 * `emissiveIntensity` (and `emissive`) are MATERIAL UNIFORMS — one value for the
 * whole batch — so a single InstancedMesh cannot give each floor its own glow
 * the way 34 separate materials did. This patch adds an `instanceEmissive`
 * vertex attribute (colour × intensity, pre-multiplied on the CPU) and swaps it
 * in for the `emissive` uniform at the exact line three.js seeds the emissive
 * accumulator, so `<emissivemap_fragment>` still multiplies the lit-window
 * texture over it afterwards — identical output, one draw call.
 */
function patchInstancedEmissive(mat) {
  if (!mat || mat.userData.ppInstEmissive) return;
  mat.userData.ppInstEmissive = true;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\nattribute vec3 instanceEmissive;\nvarying vec3 vInstEmissive;'
      )
      .replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n\tvInstEmissive = instanceEmissive;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vInstEmissive;')
      .replace(
        'vec3 totalEmissiveRadiance = emissive;',
        'vec3 totalEmissiveRadiance = vInstEmissive;'
      );
  };
  mat.needsUpdate = true;
}

// energy charge 0..1 from the multiplier (matches the 2D readout curve)
const chargeFromMult = (m) => Math.min(1, 0.06 + 0.94 * (1 - 1 / (1 + (Math.max(1, m) - 1))));

// Art-Deco setback silhouette: half-width as a function of normalized height.
function halfWidthAt(h) {
  const base = 3.7;
  let k;
  if (h < 0.42) k = 1 - 0.16 * (h / 0.42);
  else if (h < 0.7) k = 0.84 - 0.22 * ((h - 0.42) / 0.28);
  else if (h < 0.88) k = 0.62 - 0.2 * ((h - 0.7) / 0.18);
  else k = 0.42 - 0.12 * ((h - 0.88) / 0.12);
  return base * k;
}

// ---------------------------------------------------------------------------
// Window emissive texture — a grid of lit cells, drawn once on a canvas.
// ---------------------------------------------------------------------------
function makeWindowTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const x = c.getContext('2d');
  x.fillStyle = '#000';
  x.fillRect(0, 0, 64, 64);
  const cols = 6;
  const rows = 4;
  const cw = 64 / cols;
  const rh = 64 / rows;
  for (let r = 0; r < rows; r++) {
    for (let cc = 0; cc < cols; cc++) {
      const lit = ((cc * 13 + r * 7) % 10) > 2; // deterministic scatter
      x.fillStyle = lit ? '#fff' : '#151008';
      x.fillRect(cc * cw + cw * 0.22, r * rh + rh * 0.2, cw * 0.56, rh * 0.6);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

// ===========================================================================
// The tower — a stack of individually-lit floor slabs + charging corner pylons.
// ===========================================================================
function Tower({ rt, tier }) {
  const N = tier.floors;
  const winTex = useMemo(() => makeWindowTexture(), []);

  // Per-floor static geometry spec + a runtime physics slot (for the collapse).
  const floors = useMemo(() => {
    const arr = [];
    let y = 0;
    for (let i = 0; i < N; i++) {
      const h = i / (N - 1);
      const hw = halfWidthAt(h);
      const slabH = 0.9;
      const cy = y + slabH / 2;
      y += slabH + FLOOR_GAP;
      arr.push({ i, h, hw, slabH, cy, depth: hw * 2 });
    }
    const total = y;
    return { arr, total };
  }, [N, winTex]);

  const groupRef = useRef(null);
  const crownRef = useRef(null);
  const instRef = useRef(null);
  const matRef = useRef(null);
  const phys = useRef(floors.arr.map(() => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rx: 0, ry: 0, rz: 0, vrx: 0, vry: 0, vrz: 0 })));
  const collapseInit = useRef(false);
  // Matrices are only re-uploaded while the tower is coming down. This latch
  // catches the ONE frame after it stops so the stack settles upright instead of
  // freezing mid-debris.
  const wasCollapsing = useRef(false);
  const _c = useRef(new THREE.Color());
  // scratch objects for composing instance matrices — allocated once, never in the loop
  const _m = useRef(new THREE.Matrix4());
  const _p = useRef(new THREE.Vector3());
  const _q = useRef(new THREE.Quaternion());
  const _e = useRef(new THREE.Euler());
  const _s = useRef(new THREE.Vector3());
  // Per-instance emissive (colour × intensity, pre-multiplied). `emissiveIntensity`
  // is a uniform and cannot vary per instance, so the shader reads this instead.
  const emissiveAttr = useMemo(() => new Float32Array(N * 3), [N]);

  // The tower is the hero and is never off-camera in a framing we ship; culling
  // one batched mesh is all-or-nothing anyway, and during the collapse the
  // debris leaves the original bounds. Skip the test entirely.
  useLayoutEffect(() => {
    const im = instRef.current;
    if (!im) return;
    im.frustumCulled = false;
    // The collapse rewrites every matrix each frame; hint the driver so it does
    // not re-validate a STATIC_DRAW buffer 34 times a frame.
    im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Hand the per-instance emissive buffer to the geometry. This must land
    // before the material first compiles, which useLayoutEffect guarantees —
    // r3f renders on the frame AFTER commit.
    im.geometry.setAttribute('instanceEmissive', new THREE.InstancedBufferAttribute(emissiveAttr, 3));
    patchInstancedEmissive(matRef.current);
    // Seed the (static) upright stack once. Matrices are only re-uploaded while
    // the tower is collapsing — a standing tower costs zero matrix work.
    for (let i = 0; i < floors.arr.length; i++) {
      const f = floors.arr[i];
      _p.current.set(0, f.cy, 0);
      _q.current.identity();
      _s.current.set(f.hw * 2, f.slabH, f.depth);
      im.setMatrixAt(i, _m.current.compose(_p.current, _q.current, _s.current));
      im.setColorAt(i, BRONZE);
    }
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
  }, [floors, emissiveAttr]);

  useFrame((_, dt) => {
    const d = Math.min(dt, 0.05);
    const S = rt.current;
    const charge = S.chargeSmooth; // 0..1 already smoothed in the rig
    const frontH = charge; // normalized height of the charge front
    const collapsing = S.phase === 'crashed';

    // On the first collapse frame, blow the floors apart — an explosive burst,
    // fiercer and more outward toward the top (a tower snapping at its overload).
    if (collapsing && !collapseInit.current) {
      collapseInit.current = true;
      const n = phys.current.length;
      for (let i = 0; i < n; i++) {
        const p = phys.current[i];
        const frac = i / n; // 0 base .. 1 top
        const ang = Math.random() * Math.PI * 2;
        const outSpeed = (6 + Math.random() * 10) * (0.4 + frac * 1.4);
        p.vx = Math.cos(ang) * outSpeed;
        p.vz = Math.sin(ang) * outSpeed;
        p.vy = 3 + frac * 16 + Math.random() * 6; // top floors launched skyward
        p.vrx = (Math.random() - 0.5) * 10;
        p.vry = (Math.random() - 0.5) * 10;
        p.vrz = (Math.random() - 0.5) * 10;
      }
    }
    const im = instRef.current;
    if (!collapsing && collapseInit.current) {
      // Rebuild a pristine tower for the next round. Zeroing the physics alone is
      // NOT enough: since the instancing pass, a standing tower never rewrites its
      // matrices (that is the whole saving), so the buffer still held the last
      // debris frame and the "settle" upload below re-sent the wreck. The pillar
      // stayed in pieces from the first crash onward while the multiplier climbed
      // over it. Re-seed the upright stack here — once per round, N matrices.
      collapseInit.current = false;
      for (const p of phys.current) {
        p.x = p.y = p.z = p.vx = p.vy = p.vz = p.rx = p.ry = p.rz = p.vrx = p.vry = p.vrz = 0;
      }
      if (im) {
        for (let i = 0; i < floors.arr.length; i++) {
          const f = floors.arr[i];
          _p.current.set(0, f.cy, 0);
          _q.current.identity();
          _s.current.set(f.hw * 2, f.slabH, f.depth);
          im.setMatrixAt(i, _m.current.compose(_p.current, _q.current, _s.current));
        }
        im.instanceMatrix.needsUpdate = true;
      }
    }

    if (!im) return;
    const emis = emissiveAttr;

    for (let i = 0; i < floors.arr.length; i++) {
      const f = floors.arr[i];
      const p = phys.current[i];
      const j = i * 3;
      let intensity;

      if (collapsing) {
        // integrate simple gravity physics
        p.vy -= 22 * d;
        p.x += p.vx * d;
        p.y += p.vy * d;
        p.z += p.vz * d;
        p.rx += p.vrx * d;
        p.ry += p.vry * d;
        p.rz += p.vrz * d;
        // floor of the plaza
        if (f.cy + p.y < 0.2) {
          p.y = 0.2 - f.cy;
          p.vy *= -0.28;
          p.vx *= 0.6;
          p.vz *= 0.6;
        }
        _p.current.set(p.x, f.cy + p.y, p.z);
        _q.current.setFromEuler(_e.current.set(p.rx, p.ry, p.rz));
        _s.current.set(f.hw * 2, f.slabH, f.depth);
        im.setMatrixAt(i, _m.current.compose(_p.current, _q.current, _s.current));
        // fade to smouldering red as it falls
        const heat = Math.max(0, 1 - S.crashAge * 0.7);
        _c.current.copy(CRASH_RED).lerp(GOLD, heat * 0.4);
        intensity = 0.6 + heat * 2.2;
        im.setColorAt(i, BRONZE);
      } else {
        const lit = f.h <= frontH + 0.001;
        const distToFront = Math.abs(f.h - frontH);
        if (lit) {
          // white-hot at the charge front, molten gold below it
          const frontGlow = Math.max(0, 1 - distToFront / 0.12);
          _c.current.copy(GOLD_HOT).lerp(WHITE_HOT, frontGlow);
          // keep it below the bloom wash so the lit-window texture reads as crisp
          // cells rather than a solid gold slab; the front still flares white-hot
          intensity = 0.85 + frontGlow * 4.2 + S.heat * 0.7;
          _tint.copy(GOLD).multiplyScalar(0.4);
          im.setColorAt(i, _tint);
        } else {
          // dormant metal — faint pre-charge shimmer just above the front
          const near = Math.max(0, 1 - distToFront / 0.25);
          if (S.hero) {
            _c.current.copy(GOLD);
            intensity = 0.04 + near * 0.5 * (0.5 + 0.5 * Math.sin(S.t * 3 - f.h * 6));
          } else {
            // THE TABLE. Most rounds end under 2x, so for most of every round
            // most floors are dormant — and at 0.04 they were black on a black
            // sky: the monument read as a lit stump with nothing above it.
            // Dormant floors now hold a cold graphite glow, so the WHOLE pillar
            // stands at all times and the gold front is seen climbing it.
            _c.current.copy(DORMANT).lerp(GOLD, near * 0.65);
            intensity = 0.13 + near * 0.55 * (0.5 + 0.5 * Math.sin(S.t * 3 - f.h * 6));
          }
          im.setColorAt(i, BRONZE);
        }
      }

      // emissive × intensity, pre-multiplied — exactly what the `emissive`
      // uniform used to carry per material.
      emis[j] = _c.current.r * intensity;
      emis[j + 1] = _c.current.g * intensity;
      emis[j + 2] = _c.current.b * intensity;
    }

    // Three buffer uploads replace 34 draw calls' worth of uniform churn. The
    // matrices are static unless the tower is coming down, so they are only
    // re-uploaded during (and on the frame that ends) the collapse.
    if (collapsing || wasCollapsing.current) im.instanceMatrix.needsUpdate = true;
    wasCollapsing.current = collapsing;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    const ea = im.geometry.getAttribute('instanceEmissive');
    if (ea) ea.needsUpdate = true;

    // the crown (spire + beacon) blows off with the collapse
    if (crownRef.current) crownRef.current.visible = !collapsing;
  });

  return (
    <group ref={groupRef}>
      {/* Floor slabs — ONE InstancedMesh for the whole stack.
          Each floor used to be its own <mesh> + its own <meshStandardMaterial>:
          N draw calls and N material uniform uploads every frame, on the most
          expensive surface of the site. Now it is a single unit cube drawn N
          times; per-floor size/position rides the instance MATRIX, per-floor
          metal colour rides instanceColor, and per-floor glow rides the
          instanceEmissive attribute patched in above. Same pixels, 1 draw call.

          The box is 1×1×1 on purpose: the per-instance matrix carries the real
          (hw*2, slabH, depth) as scale. BoxGeometry UVs are 0..1 per face at any
          size, so the lit-window texture maps exactly as it did per-floor. */}
      <instancedMesh
        ref={instRef}
        args={[null, null, N]}
        castShadow={false}
        receiveShadow={false}
      >
        <boxGeometry args={[1, 1, 1]} />
        <meshStandardMaterial
          ref={matRef}
          metalness={0.85}
          roughness={0.32}
          // The emissive UNIFORM is dead here — patchInstancedEmissive replaces
          // it with the per-instance attribute. The map still multiplies over
          // it, which is what keeps the windows reading as cells.
          emissive={GOLD}
          emissiveIntensity={1}
          emissiveMap={winTex}
          // white, so instanceColor alone decides each floor's metal (a BRONZE
          // base here would square with the BRONZE instance colour and crush
          // the tower to near-black)
          color="#ffffff"
          toneMapped
        />
      </instancedMesh>

      {/* crown = spire + beacon; blows off on collapse */}
      <group ref={crownRef}>
        {/* crowning spire + beacon, anchored to the true tower top */}
        <mesh position={[0, floors.total + 1.3, 0]}>
          <coneGeometry args={[halfWidthAt(1) * 0.55, 2.8, 4]} />
          <meshStandardMaterial metalness={0.95} roughness={0.2} color={BRONZE} emissive={GOLD} emissiveIntensity={1.0} />
        </mesh>
        <Beacon rt={rt} y={floors.total + 3} />
      </group>
    </group>
  );
}

function Beacon({ rt, y }) {
  const ref = useRef(null);
  useFrame(() => {
    if (!ref.current) return;
    const S = rt.current;
    const b = 2 + Math.abs(Math.sin(S.t * 4)) * 8 + S.chargeSmooth * 6;
    ref.current.material.emissiveIntensity = b;
    ref.current.material.emissive.copy(S.phase === 'crashed' ? CRASH_RED : WHITE_HOT);
  });
  return (
    <mesh ref={ref} position={[0, y, 0]}>
      <sphereGeometry args={[0.16, 16, 16]} />
      <meshStandardMaterial emissive={WHITE_HOT} emissiveIntensity={6} color="#000" toneMapped />
    </mesh>
  );
}

// ===========================================================================
// Embers rising off the charge front (Points).
// ===========================================================================
function Embers({ rt, tier, towerTotal }) {
  const COUNT = tier.embers;
  const ref = useRef(null);
  const data = useMemo(() => {
    const pos = new Float32Array(COUNT * 3);
    const seed = new Float32Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 5;
      pos[i * 3 + 1] = Math.random() * towerTotal;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 5;
      seed[i] = Math.random();
    }
    return { pos, seed };
  }, [COUNT, towerTotal]);

  useFrame((_, dt) => {
    const g = ref.current;
    if (!g) return;
    const S = rt.current;
    const arr = g.geometry.attributes.position.array;
    const frontY = S.chargeSmooth * towerTotal;
    const rise = S.phase === 'running' ? 1 : 0.25;
    for (let i = 0; i < COUNT; i++) {
      const j = i * 3;
      arr[j + 1] += (2.2 + data.seed[i] * 3) * rise * Math.min(dt, 0.05);
      arr[j] += Math.sin(S.t * 1.3 + data.seed[i] * 40) * 0.01;
      // recycle: respawn near the charge front once risen past it + a margin
      if (arr[j + 1] > frontY + 3 || arr[j + 1] > towerTotal + 3) {
        arr[j] = (Math.random() - 0.5) * 5;
        arr[j + 1] = Math.max(0.2, frontY - Math.random() * 2);
        arr[j + 2] = (Math.random() - 0.5) * 5;
      }
    }
    g.geometry.attributes.position.needsUpdate = true;
    g.material.opacity = S.phase === 'crashed' ? 0.15 : 0.85;
  });

  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" count={COUNT} array={data.pos} itemSize={3} />
      </bufferGeometry>
      <pointsMaterial
        size={0.11}
        color={GOLD_HOT}
        transparent
        opacity={0.85}
        depthWrite={false}
        blending={THREE.AdditiveBlending}
        toneMapped={false}
      />
    </points>
  );
}

// ===========================================================================
// Distant city silhouette — a ring of dark towers to frame the hero.
//
// Was 90 individual meshes = 90 draw calls for background scenery nobody looks
// at directly. Now three InstancedMeshes (dark / dim-lit / bright-lit) = THREE
// draw calls, identical silhouette. This alone is the biggest CPU cut in the
// scene on integrated graphics.
// ===========================================================================
const CITY_BANDS = [
  { lit: false, intensity: 0 },
  { lit: true, intensity: 0.45 },
  { lit: true, intensity: 0.95 },
];

function CityBatch({ matrices, tex, intensity }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    for (let i = 0; i < matrices.length; i++) m.setMatrixAt(i, matrices[i]);
    m.instanceMatrix.needsUpdate = true;
    m.frustumCulled = false; // one huge ring — culling the whole batch is wrong
  }, [matrices]);
  if (!matrices.length) return null;
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, matrices.length]}>
      <boxGeometry args={[1, 1, 1]} />
      <meshStandardMaterial
        color="#04050a"
        metalness={0.2}
        roughness={1}
        emissive={GOLD}
        emissiveIntensity={intensity}
        emissiveMap={tex}
      />
    </instancedMesh>
  );
}

function City({ tier }) {
  const winTex = useMemo(() => makeWindowTexture(), []);
  const bands = useMemo(() => {
    const out = CITY_BANDS.map(() => []);
    const rand = (() => {
      let s = 1337;
      return () => {
        s = (s * 16807) % 2147483647;
        return s / 2147483647;
      };
    })();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    // two concentric rings of slim towers, well beyond the hot key-light radius
    for (let i = 0; i < tier.city; i++) {
      const ring = i % 2;
      const ang = rand() * Math.PI * 2;
      const rad = (ring ? 62 : 44) + rand() * 24;
      const h = 8 + rand() * 40;
      const w = 2 + rand() * 3.5;
      const d = 2 + rand() * 3.5;
      const lit = rand() > 0.45;
      const bright = rand() > 0.5;
      pos.set(Math.cos(ang) * rad, h / 2, Math.sin(ang) * rad - 8);
      scl.set(w, h, d);
      m.compose(pos, q, scl);
      out[lit ? (bright ? 2 : 1) : 0].push(m.clone());
    }
    return out;
  }, [tier.city]);

  return (
    <group>
      {bands.map((matrices, i) => (
        <CityBatch
          key={i}
          matrices={matrices}
          tex={CITY_BANDS[i].lit ? winTex : null}
          intensity={CITY_BANDS[i].intensity}
        />
      ))}
    </group>
  );
}

// ===========================================================================
// Cheap plaza — the mid/low stand-in for MeshReflectorMaterial.
//
// MeshReflectorMaterial re-renders the ENTIRE scene into a 1024² target every
// frame and then blurs it: on integrated graphics that is single-handedly ~half
// the frame budget. This fakes the same read for free: a dark metal floor plus
// one additive quad carrying a baked radial gold falloff, so the tower still
// appears to pool light onto the plaza.
// ===========================================================================
function makeGlowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,190,110,0.85)');
  g.addColorStop(0.22, 'rgba(255,150,60,0.34)');
  g.addColorStop(0.55, 'rgba(150,80,25,0.10)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

function CheapPlaza({ rich = false }) {
  const tex = useMemo(() => makeGlowTexture(), []);
  // `rich` = the surface that used to carry MeshReflectorMaterial. It keeps the
  // reflector's exact base material response (same colour / metalness /
  // roughness, so the key light and the fog meet the floor identically) and
  // trades the live 1024²-scene-in-a-render-target for two additive quads: a
  // wide ambient wash plus a tight hot pool right under the pillar. At
  // blur=[180,70] / mixBlur=0.9 the real reflection WAS a soft radial smear —
  // this is the same smear, painted once into a 128² canvas.
  return (
    <group>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
        <planeGeometry args={[220, 220]} />
        <meshStandardMaterial
          color={rich ? '#06070b' : '#07080d'}
          metalness={rich ? 0.85 : 0.8}
          roughness={rich ? 0.5 : 0.35}
        />
      </mesh>
      {rich && (
        // wide ambient bounce — what the blurred skyline used to contribute
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.01, 0]}>
          <planeGeometry args={[150, 150]} />
          <meshBasicMaterial
            map={tex}
            transparent
            opacity={0.34}
            depthWrite={false}
            blending={THREE.AdditiveBlending}
            toneMapped={false}
          />
        </mesh>
      )}
      {/* fake reflection pool — one transparent quad, no render target */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
        <planeGeometry args={[62, 62]} />
        <meshBasicMaterial
          map={tex}
          transparent
          opacity={rich ? 0.95 : 0.85}
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
}

// ===========================================================================
// Camera rig — slow orbit + crane, driven by the charge; violent shake on crash.
// In ASCENT mode the height + lookAt are driven by page-scroll progress (S.asc,
// smoothed in Rig): scrolling literally flies the camera UP the pillar, from the
// plaza (asc≈0) to the crowning beacon (asc≈1), spiralling gently inward.
// ===========================================================================
const lerp = THREE.MathUtils.lerp;
const smoothstep = (t) => t * t * (3 - 2 * t);

function CameraRig({ rt, towerTotal }) {
  const { camera } = useThree();
  const look = useRef(new THREE.Vector3(0, towerTotal * 0.4, 0));
  useFrame((_, dt) => {
    const S = rt.current;
    const d = Math.min(dt, 0.05);
    if (S._camT === undefined) S._camT = 0.62; // start on a 3/4 hero angle
    S._camT += d * 0.085;

    // Smooth the raw pointer / scroll inputs (interactive hero parallax).
    S._pxs = (S._pxs || 0) + (((S.px || 0)) - (S._pxs || 0)) * Math.min(1, d * 3.2);
    S._pys = (S._pys || 0) + (((S.py || 0)) - (S._pys || 0)) * Math.min(1, d * 3.2);
    S._scs = (S._scs || 0) + (((S.scroll || 0)) - (S._scs || 0)) * Math.min(1, d * 4);

    // Crash shake — shared by both framings.
    let shx = 0;
    let shy = 0;
    let shz = 0;
    if (S.phase === 'crashed' && S.crashAge < 1.2) {
      const k = (1.2 - S.crashAge) / 1.2;
      const amp = k * k * 4.5;
      shx = (Math.random() - 0.5) * amp;
      shy = (Math.random() - 0.5) * amp;
      shz = (Math.random() - 0.5) * amp;
    }

    // ---------------------------------------------------------------------
    // THE ASCENT — scroll-driven flight up the pillar.
    // ---------------------------------------------------------------------
    if (S.ascent) {
      const a01 = Math.min(1, Math.max(0, S.asc || 0));
      // A touch of ease at the very ends so arrival/departure settle softly,
      // but stay near-linear through the middle so scroll maps 1:1 to altitude.
      const e = a01 < 0.14 ? lerp(0, 0.14, smoothstep(a01 / 0.14))
        : a01 > 0.86 ? lerp(0.86, 1, smoothstep((a01 - 0.86) / 0.14))
        : a01;

      const bob = Math.sin(S.t * 0.5) * 0.16;
      // Camera cranes from just above the plaza up past the crown.
      const camY = lerp(towerTotal * 0.04, towerTotal * 1.02, e) + bob + shy;
      // Closes in as it rises: a wide heroic establishing shot → intimate summit.
      const rad = lerp(towerTotal * 0.74, towerTotal * 0.34, e);
      // Gentle continuous spiral (drifts even at rest → the monument feels alive),
      // plus a scroll-linked sweep and pointer parallax.
      const ang = 0.58 + S.t * 0.012 + e * 0.9 + S._pxs * 0.2;

      camera.position.set(Math.sin(ang) * rad + shx, camY, Math.cos(ang) * rad + shz);
      // Gaze leads UP the tower at the base (aspiration), eases level with the
      // beacon at the summit (the payoff).
      const lookY = camY + lerp(towerTotal * 0.30, towerTotal * 0.02, e);
      look.current.set(S._pxs * towerTotal * 0.02, lookY, 0);
      camera.lookAt(look.current);
      return;
    }

    // mouse-tilt swings the orbit angle; auto-orbit continues underneath it
    const a = S._camT + S._pxs * 0.42;
    // Hero mode frames the whole monument + skyline from further back (a
    // cinematic establishing shot); the in-game table keeps the original
    // intimate framing. Hero also cranes/pulls with pointer + page scroll.
    const wide = S.hero;
    const rad = towerTotal * ((wide ? 1.72 : 1.34) - S.chargeSmooth * (wide ? 0.14 : 0.12) - S._scs * 0.18);
    const height = towerTotal * ((wide ? 0.44 : 0.38) + S.chargeSmooth * (wide ? 0.12 : 0.18) + S._scs * 0.5 - S._pys * 0.08);

    camera.position.x = Math.sin(a) * rad + shx;
    camera.position.z = Math.cos(a) * rad + shz;
    camera.position.y = height + shy;
    look.current.set(
      S._pxs * towerTotal * 0.03,
      towerTotal * (0.44 + S.chargeSmooth * 0.06 + S._scs * 0.32),
      0
    );
    camera.lookAt(look.current);
  });
  return null;
}

// ===========================================================================
// Post FX + the animation clock that smooths the incoming props.
// ===========================================================================
function Rig({ rt, tier, towerTotal, demo, progressRef }) {
  // HALF-RES BLOOM. `<Bloom mipmapBlur>` ignores `resolutionScale` (that prop
  // only sizes the legacy Kawase path), so the luminance prefilter runs at the
  // FULL canvas size — one extra 1.3 Mpx pass every frame. Bloom is a blur:
  // prefiltering at half resolution is invisible, and 4× cheaper.
  //
  // Only the luminance pass is halved, never the mipmap chain: the mip levels
  // define the blur's SCREEN-SPACE radius, so shrinking them would visibly
  // tighten the halo. Level 0 is already half-canvas, so it now reads a texture
  // of its own size — same halo, a quarter of the prefilter fill.
  const bloomRef = useRef(null);
  useLayoutEffect(() => {
    const b = bloomRef.current;
    if (b?.luminancePass?.resolution) b.luminancePass.resolution.scale = 0.5;
  }, [tier.bloom]);

  // advance the smoothed clock every frame
  useFrame((_, dt) => {
    const S = rt.current;
    const d = Math.min(dt, 0.05);
    // QA instrumentation: a perf harness sets window.__ppFrameCount = 0 and reads
    // it back to prove the scene is actually PAUSED when it should be. One
    // property lookup per frame — free.
    if (typeof window !== 'undefined' && window.__ppFrameCount !== undefined) window.__ppFrameCount++;
    S.t += d;
    // ASCENT: temporally smooth the raw scroll progress so the flight glides
    // (never a stutter step) while staying tightly coupled to the wheel.
    if (progressRef) {
      const target = Math.min(1, Math.max(0, progressRef.current || 0));
      if (S.asc === undefined) S.asc = target;
      S.asc += (target - S.asc) * Math.min(1, d * 5);
    }
    // HERO DEMO: when no live round is climbing, the monument breathes on its
    // own — a slow molten charge rising and settling so it is always alive and
    // cinematic at first paint. A real running/crashed round always takes over.
    let targetCharge;
    if (demo && S.phase !== 'running' && S.phase !== 'crashed') {
      if (S.ascent) {
        // THE ASCENT: the molten charge front rises WITH the camera — you ignite
        // the pillar floor-by-floor as you climb, so every altitude is alive and
        // the summit blazes white-hot. A live running round always overrides this.
        const a = Math.min(1, Math.max(0, S.asc || 0));
        const shimmer = 0.03 * Math.sin(S.t * 1.6);
        targetCharge = 0.4 + 0.56 * a + shimmer; // base glow at the plaza → near-full at the crown
        S.heat = 0.24 + 0.62 * a; // hotter / whiter toward the summit (never red — that's crash)
      } else {
        const s = 0.5 + 0.5 * Math.sin(S.t * 0.26 - Math.PI / 2);
        targetCharge = 0.52 + 0.34 * s * s; // 0.52 .. 0.86, dwelling mid then surging
        S.heat = 0.3 + 0.32 * s; // keep the surge molten-gold, never red (red is for crash)
      }
    } else {
      targetCharge = chargeFromMult(S.multiplier);
      S.heat = Math.min(1, (S.multiplier - 1) / 14);
    }
    S.chargeSmooth += (targetCharge - S.chargeSmooth) * Math.min(1, d * (demo ? 2.4 : 6));
    if (S.phase === 'crashed') S.crashAge += d;
  });

  return (
    <>
      {/* Bloom carries the cinematic light — the charge front and beacon bloom
          into halos while the metal keeps its edges. It is also a full-screen
          multi-pass effect on top of an extra render target, so it is HIGH TIER
          ONLY; mid/low get no EffectComposer at all (not even Vignette — the
          composer's own target + copy pass costs more than the vignette is
          worth, and a CSS gradient overlay reproduces it for nothing).
          GodRays stays removed: it needs a live sun-mesh ref at composer-init
          and races to null, crashing addPass. */}
      {tier.bloom && (
        <EffectComposer multisampling={0} disableNormalPass>
          <Bloom
            ref={bloomRef}
            intensity={1.25}
            luminanceThreshold={0.55}
            luminanceSmoothing={0.8}
            mipmapBlur
            kernelSize={KernelSize.MEDIUM}
          />
          <Vignette eskil={false} offset={0.2} darkness={1.05} />
        </EffectComposer>
      )}
    </>
  );
}

// ===========================================================================
// Visibility gate — an invisible canvas must cost ZERO frames.
//
// Two independent kill switches, OR'd:
//   · IntersectionObserver on the canvas wrapper (or an explicit `observeRef`,
//     e.g. the landing's tall acts wrapper, since the hero canvas itself is
//     position:fixed and would always report as intersecting)
//   · document.visibilitychange — a backgrounded tab or a minimised installed
//     PWA keeps firing rAF on some platforms; we refuse to spend it.
// Feeds r3f's frameloop: 'never' stops the render loop dead.
// ===========================================================================
function useRenderActive(wrapRef, observeRef) {
  const [active, setActive] = useState(true);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const el = observeRef?.current || wrapRef.current;
    let onscreen = true;
    let visible = !document.hidden;
    const sync = () => setActive(onscreen && visible);

    const onVis = () => {
      visible = !document.hidden;
      sync();
    };
    document.addEventListener('visibilitychange', onVis);

    let io;
    if (el && 'IntersectionObserver' in window) {
      io = new IntersectionObserver(
        ([e]) => {
          onscreen = e.isIntersecting;
          sync();
        },
        // a little slack so the scene is already warm the instant it scrolls in
        { rootMargin: '160px 0px', threshold: 0 }
      );
      io.observe(el);
    }
    sync();
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      io?.disconnect();
    };
  }, [wrapRef, observeRef]);
  return active;
}

// Screen-space sky for the game table: near-black at the top, a faint
// blue-graphite haze where the pillar's body stands, dark again at the plaza.
// One 2x256 gradient, drawn as the background quad — zero per-frame cost.
function makeHazeTexture() {
  const c = document.createElement('canvas');
  c.width = 2;
  c.height = 256;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#040509');
  g.addColorStop(0.38, '#0b0e16');
  g.addColorStop(0.62, '#161b29');
  g.addColorStop(0.8, '#0e1119');
  g.addColorStop(1, '#07080c');
  x.fillStyle = g;
  x.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ===========================================================================
// Public component
// ===========================================================================
export default function Tower3D({
  multiplier = 1,
  phase = 'idle',
  crashPoint = 0,
  interactive = false,
  forceHigh = false,
  demo = false,
  progressRef = null,
  // Hard ceiling on devicePixelRatio for THIS mount. The landing hero is a
  // full-viewport canvas behind text — it can afford far fewer pixels than the
  // small in-game stage, so the page passes a lower cap.
  dprCap = 2,
  // Element whose on-screen-ness gates rendering (defaults to the canvas wrapper).
  observeRef = null,
}) {
  // The watchdog lives here: this is the mount that actually pays for frames.
  const detected = useDeviceTier({ watchdog: true });
  // forceHigh promotes the full cinematic budget even where the probe is
  // conservative (e.g. software-WebGL / headless capture) so the flagship look
  // is what we author against. Real low-end devices still get the lean path.
  const tier = forceHigh
    ? {
        ...detected,
        tier: 'high',
        isHigh: true,
        isMid: false,
        isLow: false,
        postFX: true,
        bloom: true,
        reflector: true,
        stars: true,
        floors: 34,
        embers: 240,
        city: 96,
        reducedMotion: false,
        dpr: Math.min(detected.dpr || 1.5, 1.5),
      }
    : detected;

  const wrapRef = useRef(null);
  const active = useRenderActive(wrapRef, observeRef);
  const dpr = Math.min(tier.dpr || 1, dprCap);

  // Shared mutable runtime state — mutated from props WITHOUT re-rendering the
  // scene graph, then read inside useFrame. This is what keeps 60fps while the
  // parent re-renders on every socket tick.
  const rt = useRef({
    multiplier: 1,
    phase: 'idle',
    crashPoint: 0,
    chargeSmooth: 0.06,
    heat: 0,
    t: 0,
    crashAge: 0,
  });

  rt.current.multiplier = multiplier;
  rt.current.crashPoint = crashPoint;
  rt.current.hero = demo; // wide establishing framing + scroll crane for the landing
  rt.current.ascent = !!progressRef; // scroll-driven vertical flight up the pillar

  // Interactive hero parallax: feed the rig raw pointer + scroll (read in useFrame,
  // never triggering React re-renders). Gated off for the in-game table view.
  useEffect(() => {
    if (!interactive || typeof window === 'undefined') return;
    const onMove = (e) => {
      rt.current.px = (e.clientX / (window.innerWidth || 1)) * 2 - 1;
      rt.current.py = (e.clientY / (window.innerHeight || 1)) * 2 - 1;
    };
    const onScroll = () => {
      const vh = window.innerHeight || 800;
      rt.current.scroll = Math.min(1, (window.scrollY || 0) / vh);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('scroll', onScroll);
    };
  }, [interactive]);

  // Phase transitions: sounds + collapse clock. (Prop write above is render-safe.)
  const prevPhase = useRef('idle');
  useEffect(() => {
    const S = rt.current;
    if (phase !== prevPhase.current) {
      if (phase === 'crashed') {
        S.crashAge = 0;
        play('crash');
      } else if (phase === 'betting') {
        S.chargeSmooth = 0.06;
        S.crashAge = 0;
      }
      prevPhase.current = phase;
    }
    S.phase = phase;
  }, [phase]);

  // climb ticks — fire as the multiplier crosses whole/half steps
  const lastTick = useRef(0);
  useEffect(() => {
    if (phase !== 'running') {
      lastTick.current = 0;
      return;
    }
    const step = Math.floor(multiplier * 2); // every 0.5x
    if (step !== lastTick.current) {
      lastTick.current = step;
      play('climb', { value: multiplier });
    }
  }, [multiplier, phase]);

  // DOM crash-flash overlay — a screen-space white→red punch (reliable, cheap)
  const [flash, setFlash] = useState(0);
  useEffect(() => {
    if (phase === 'crashed') {
      setFlash(1);
      const t = setTimeout(() => setFlash(0), 80);
      return () => clearTimeout(t);
    }
  }, [phase]);

  // tower height in world units (used to place camera/city/sun)
  const N = tier.floors;
  const towerTotal = useMemo(() => {
    let y = 0;
    for (let i = 0; i < N; i++) y += 0.9 + FLOOR_GAP;
    return y;
  }, [N]);

  // ── The scene graph, frozen ────────────────────────────────────────────────
  // The parent re-renders on EVERY socket tick (multiplier, phase, balance…),
  // and each of those re-renders used to make r3f reconcile this entire subtree
  // — 30+ floor meshes, three instanced city batches, the composer — several
  // times a second, purely to produce an identical tree. All live values already
  // travel through the `rt` ref and are read inside useFrame, so the JSX only
  // ever changes when the *tier* changes. Memoising it on those primitives makes
  // React bail out of the subtree entirely: ticks now cost zero reconciliation.
  const scene = useMemo(
    () => (
      <>
      {/* warm cinematic lighting — kept tight to the hero so the skyline stays dark.
          Every extra light multiplies the per-fragment cost of every standard
          material in the scene, so the hemisphere fill is high-tier only. */}
      <ambientLight intensity={tier.isHigh ? 0.1 : 0.16} color="#3a3550" />
      {tier.isHigh && <hemisphereLight args={['#241f38', '#050509', 0.3]} />}
      <directionalLight position={[14, 34, -18]} intensity={0.42} color="#ffd9a0" />
      {/* soft base fill so dormant floors read — kept dim to avoid a specular blob */}
      <pointLight position={[6, towerTotal * 0.18, 12]} intensity={7} distance={26} decay={2.4} color="#ffbf7a" />

      {tier.stars && <Stars radius={140} depth={50} count={600} factor={3.4} saturation={0} fade speed={0.4} />}

      <Tower rt={rt} tier={tier} />
      {tier.embers > 0 && <Embers rt={rt} tier={tier} towerTotal={towerTotal} />}
      <City tier={tier} />

      {/* mirror-black plaza — a BAKED fake mirror, never a live render target */}
      <CheapPlaza rich={tier.reflector} />

      <CameraRig rt={rt} towerTotal={towerTotal} />
      <Rig rt={rt} tier={tier} towerTotal={towerTotal} demo={demo} progressRef={progressRef} />
      </>
    ),
    // Everything else that matters is mutated through `rt` and read in useFrame.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      tier.tier, tier.isHigh, tier.stars, tier.embers, tier.city, tier.floors,
      tier.bloom, tier.reflector, towerTotal, demo, progressRef,
    ]
  );

  return (
    <>
    <div ref={wrapRef} className="tower-canvas-wrap" style={{ position: 'absolute', inset: 0 }}>
    <Canvas
      className="tower-canvas"
      dpr={dpr}
      // 'never' halts the render loop entirely — offscreen or backgrounded, this
      // canvas draws NOTHING and burns no GPU.
      frameloop={active ? 'always' : 'never'}
      gl={{ antialias: false, powerPreference: 'high-performance', alpha: false }}
      camera={{ position: [0, towerTotal * 0.44, towerTotal * 1.28], fov: 46, near: 0.1, far: 400 }}
      onCreated={({ gl, scene: s }) => {
        // QA instrumentation only — one assignment at context creation, free.
        if (typeof window !== 'undefined') window.__ppGL = gl;
        gl.toneMapping = THREE.ACESFilmicToneMapping;
        gl.toneMappingExposure = 1.05;
        s.fog = new THREE.FogExp2(new THREE.Color('#0a0b12'), 0.014);
        // The table gets a haze band behind the pillar (screen-space, free) so
        // its silhouette always separates from the sky; the landing hero keeps
        // its approved flat night.
        s.background = demo ? new THREE.Color('#06070c') : makeHazeTexture();
      }}
    >
      {scene}
    </Canvas>
    {/* Vignette without a post-processing pass — mid/low get the same cinematic
        edge falloff for literally zero GPU cost. */}
    {!tier.bloom && (
      <div
        aria-hidden="true"
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          background:
            'radial-gradient(118% 96% at 50% 46%, transparent 38%, rgba(6,7,11,0.42) 78%, rgba(6,7,11,0.78) 100%)',
        }}
      />
    )}
    </div>
    {/* crash flash overlay — sits above the canvas, below the readout HUD */}
    <div
      aria-hidden="true"
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 1,
        pointerEvents: 'none',
        opacity: flash,
        transition: flash ? 'none' : 'opacity 0.55s ease-out',
        background:
          'radial-gradient(120% 80% at 50% 55%, rgba(255,255,255,0.55) 0%, rgba(255,45,35,0.65) 35%, rgba(120,10,8,0.4) 100%)',
        mixBlendMode: 'screen',
      }}
    />
    </>
  );
}
