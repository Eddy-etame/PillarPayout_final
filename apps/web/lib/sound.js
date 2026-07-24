// ============================================================================
// sound.js — synthesized game audio (AURUM cinematic foundation)
//
// ZERO asset files. Every cue is generated live with the Web Audio API, so the
// bundle carries no .mp3/.wav and nothing to download on a metered Cameroon
// connection. Instead of "beep beep" we build RICH, layered voices —
// multi-oscillator bodies through tracking BiquadFilters, envelope-shaped noise
// beds, a shared reverb bus, and a master limiter that glues the layers.
//
//   import { play, setMuted, toggleMute, isMuted, primeAudio } from '@/lib/sound';
//
//   play('bet')       // soft tactile click — a low "thock" + filtered tick
//   play('tick')      // soft woodblock metronome during the betting countdown
//   play('climb')     // warm rising filtered tone + air sweep; brighter & higher
//   play('climb', { value: mult })   // …as the multiplier climbs (tension builds)
//   play('cashout')   // satisfying major bell chord with a shimmer tail
//   play('crash')     // deep sub boom + downward sweep + filtered noise collapse
//
//   primeAudio()      // call inside the FIRST user gesture (click/tap) to unlock
//                     // the AudioContext (browsers block autoplay). The sound
//                     // manager also auto-primes on the first document click.
//   setMuted(true) | toggleMute() | isMuted()  — persisted to localStorage
//
// ADAPTIVE: on the first unlock we probe the device with scoreDevice(). High-tier
// hardware gets the full layered treatment (convolution reverb, stereo spread,
// extra air/shimmer voices). Low-end Android drops to a lean feedback-delay verb
// and fewer voices so audio never fights the 60fps render budget.
//
// All cues respect the mute flag and fail silently where WebAudio is missing.
// ============================================================================

import { scoreDevice } from '@/hooks/useDeviceTier';

const STORAGE_KEY = 'pp:muted';
const isBrowser = typeof window !== 'undefined';

let ctx = null;
let master = null;       // dry+wet bus -> limiter -> destination
let reverbSend = null;   // input gain to the reverb network (per-voice sends)
let hifi = false;        // adaptive quality flag, decided once on first unlock
let muted = false;
let primed = false;
const listeners = new Set(); // mute-state subscribers (for a UI toggle)

// ---- state boot ------------------------------------------------------------
if (isBrowser) {
  try {
    muted = localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    /* private mode / storage blocked */
  }
}

// Procedural impulse response — exponentially-decaying stereo noise. Gives the
// convolver a warm, diffuse room without shipping a single byte of audio.
function makeImpulse(c, seconds, decay) {
  const rate = c.sampleRate;
  const len = Math.max(1, Math.floor(rate * seconds));
  const ir = c.createBuffer(2, len, rate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const t = i / len;
      // A hair of early build-up, then a long exponential tail.
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay) * (0.6 + 0.4 * t);
    }
  }
  return ir;
}

function ensureCtx() {
  if (!isBrowser) return null;
  if (ctx) return ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();

  // Decide quality once, now that we're inside a gesture and navigator is live.
  try {
    // Audio is not the bottleneck — 'high' is now reserved for discrete GPUs, so
    // key off "not the leanest device" rather than the render tier's top slot.
    hifi = scoreDevice().tier !== 'low';
  } catch {
    hifi = false;
  }

  // master -> limiter -> destination. The compressor acts as a gentle brickwall
  // so stacked climb ticks / the crash boom never clip harshly.
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.9;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -8;
  limiter.knee.value = 24;
  limiter.ratio.value = 3.5;
  limiter.attack.value = 0.003;
  limiter.release.value = 0.18;
  master.connect(limiter);
  limiter.connect(ctx.destination);

  // Reverb bus. High tier = true convolution room; low tier = a cheap damped
  // feedback delay that still gives cues space without the convolver cost.
  reverbSend = ctx.createGain();
  reverbSend.gain.value = 1;
  const wet = ctx.createGain();
  wet.gain.value = hifi ? 0.5 : 0.32;
  if (hifi) {
    const conv = ctx.createConvolver();
    conv.buffer = makeImpulse(ctx, 1.8, 3.2);
    reverbSend.connect(conv);
    conv.connect(wet);
  } else {
    const delay = ctx.createDelay(1.0);
    delay.delayTime.value = 0.11;
    const damp = ctx.createBiquadFilter();
    damp.type = 'lowpass';
    damp.frequency.value = 2400;
    const fb = ctx.createGain();
    fb.gain.value = 0.34;
    reverbSend.connect(delay);
    delay.connect(damp);
    damp.connect(fb);
    fb.connect(delay); // feedback loop
    damp.connect(wet);
  }
  wet.connect(master);

  return ctx;
}

// Browsers start the context suspended until a user gesture. Call primeAudio()
// from a real click/tap, or rely on the global one-shot listener below.
export function primeAudio() {
  const c = ensureCtx();
  if (!c) return;
  if (c.state === 'suspended') c.resume().catch(() => {});
  primed = true;
}

if (isBrowser) {
  const unlock = () => {
    primeAudio();
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
  };
  window.addEventListener('pointerdown', unlock, { once: true });
  window.addEventListener('keydown', unlock, { once: true });
}

// ---- mute API --------------------------------------------------------------
function emit() {
  listeners.forEach((fn) => {
    try {
      fn(muted);
    } catch {
      /* ignore listener errors */
    }
  });
}

export function isMuted() {
  return muted;
}

export function setMuted(next) {
  muted = !!next;
  if (isBrowser) {
    try {
      localStorage.setItem(STORAGE_KEY, muted ? '1' : '0');
    } catch {
      /* ignore */
    }
  }
  if (master && ctx) {
    // Smooth ramp so muting mid-cue doesn't click.
    master.gain.setTargetAtTime(muted ? 0 : 0.9, ctx.currentTime, 0.02);
  }
  emit();
  return muted;
}

export function toggleMute() {
  return setMuted(!muted);
}

/** Subscribe to mute changes (returns an unsubscribe fn). For a React toggle. */
export function onMuteChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

// ---- synthesis primitives --------------------------------------------------
// A single filtered, enveloped, optionally-panned oscillator voice with a
// per-voice reverb send. The building block for every rich cue below.
function voice(
  c,
  {
    type = 'sine',
    freq = 440,
    to = null,
    glide = 'exp',
    start = 0,
    attack = 0.008,
    dur = 0.2,
    gain = 0.3,
    detune = 0,
    filter = null, // { type, freq, to, q }
    reverb = 0, // 0..1 send amount
    pan = 0,
  }
) {
  const t0 = c.currentTime + start;
  const osc = c.createOscillator();
  osc.type = type;
  osc.detune.value = detune;
  osc.frequency.setValueAtTime(freq, t0);
  if (to && to !== freq) {
    if (glide === 'exp') osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), t0 + dur);
    else osc.frequency.linearRampToValueAtTime(to, t0 + dur);
  }

  let node = osc;
  if (filter) {
    const bq = c.createBiquadFilter();
    bq.type = filter.type || 'lowpass';
    bq.frequency.setValueAtTime(Math.max(20, filter.freq), t0);
    if (filter.to) bq.frequency.exponentialRampToValueAtTime(Math.max(20, filter.to), t0 + dur);
    if (filter.q != null) bq.Q.value = filter.q;
    node.connect(bq);
    node = bq;
  }

  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  node.connect(g);

  let out = g;
  if (pan && c.createStereoPanner) {
    const p = c.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p);
    out = p;
  }
  out.connect(master);
  if (reverb > 0 && reverbSend) {
    const sg = c.createGain();
    sg.gain.value = reverb;
    out.connect(sg).connect(reverbSend);
  }

  osc.start(t0);
  osc.stop(t0 + dur + 0.05);
  return { osc, g };
}

// Enveloped, filter-swept noise bed — the "air", the debris, the collapse.
function noise(
  c,
  {
    start = 0,
    dur = 0.25,
    gain = 0.3,
    type = 'lowpass',
    freq = 2000,
    to = null,
    q = 0.7,
    curve = 'exp',
    attack = 0.005,
    reverb = 0,
    pan = 0,
    color = 'white',
  }
) {
  const t0 = c.currentTime + start;
  const frames = Math.max(1, Math.floor(c.sampleRate * dur));
  const buf = c.createBuffer(1, frames, c.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < frames; i++) {
    let w = Math.random() * 2 - 1;
    if (color === 'pink') {
      // 1-pole lowpass on white -> softer, "pink-ish" rumble for the boom.
      last = 0.97 * last + 0.03 * w;
      w = last * 6;
    }
    d[i] = w;
  }
  const src = c.createBufferSource();
  src.buffer = buf;

  const bq = c.createBiquadFilter();
  bq.type = type;
  bq.frequency.setValueAtTime(Math.max(20, freq), t0);
  if (to) {
    if (curve === 'exp') bq.frequency.exponentialRampToValueAtTime(Math.max(20, to), t0 + dur);
    else bq.frequency.linearRampToValueAtTime(Math.max(20, to), t0 + dur);
  }
  bq.Q.value = q;

  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(bq).connect(g);

  let out = g;
  if (pan && c.createStereoPanner) {
    const p = c.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p);
    out = p;
  }
  out.connect(master);
  if (reverb > 0 && reverbSend) {
    const sg = c.createGain();
    sg.gain.value = reverb;
    out.connect(sg).connect(reverbSend);
  }

  src.start(t0);
  src.stop(t0 + dur + 0.05);
}

// ---- cue definitions -------------------------------------------------------
const CUES = {
  // Bet placed — a soft tactile click: low body "thock" + a filtered noise tick
  // + a whisper of high shimmer. Confident, premium, not beepy.
  bet(c) {
    voice(c, {
      type: 'triangle',
      freq: 200,
      to: 130,
      dur: 0.09,
      attack: 0.003,
      gain: 0.22,
      filter: { type: 'lowpass', freq: 900, to: 380, q: 1 },
    });
    noise(c, { dur: 0.028, gain: 0.09, type: 'bandpass', freq: 1500, q: 1.3, attack: 0.001 });
    voice(c, { type: 'sine', freq: 2100, dur: 0.03, gain: 0.045, attack: 0.001, reverb: hifi ? 0.12 : 0 });
  },

  // Countdown metronome — a soft woodblock: fundamental + a quick overtone body.
  tick(c) {
    voice(c, { type: 'sine', freq: 840, dur: 0.05, gain: 0.08, attack: 0.002, reverb: hifi ? 0.08 : 0 });
    voice(c, { type: 'sine', freq: 1290, dur: 0.028, gain: 0.03, attack: 0.001 });
  },

  // Climb — a warm rising filtered tone (dual detuned osc through a tracking
  // lowpass) plus a subtle noise "air" sweep. Pitch, brightness and detune all
  // track the multiplier so the tension audibly builds as the pillar rises.
  climb(c, opts = {}) {
    const v = Math.max(1, Number(opts.value) || 1);
    const p = Math.min(1, Math.log2(v) / Math.log2(24)); // 0..1 across 1x..~24x
    const base = 180 + p * 520; // pitch rises 180 -> 700 Hz
    const bright = 500 + p * 4500; // filter opens 500 -> 5000 Hz (gets brighter)
    const detune = 4 + p * 22; // voices splay apart -> rising tension

    voice(c, {
      type: 'sawtooth',
      freq: base,
      to: base * 1.04,
      dur: 0.16,
      attack: 0.012,
      gain: 0.1,
      detune: -detune,
      filter: { type: 'lowpass', freq: bright * 0.7, to: bright, q: 6 },
      reverb: hifi ? 0.18 : 0,
      pan: -0.15,
    });
    voice(c, {
      type: 'triangle',
      freq: base * 1.005,
      to: base * 1.045,
      dur: 0.16,
      attack: 0.012,
      gain: 0.08,
      detune,
      filter: { type: 'lowpass', freq: bright, q: 3 },
      pan: 0.15,
    });
    if (hifi) {
      noise(c, {
        dur: 0.14,
        gain: 0.03 + p * 0.05,
        type: 'bandpass',
        freq: bright * 0.8,
        to: bright * 1.4,
        q: 0.9,
        attack: 0.02,
        reverb: 0.25,
      });
    }
  },

  // Cashout — a satisfying major bell chord (C major) with inharmonic bell
  // partials, a warm sub for weight, and a shimmering top that rings out in the
  // reverb. This is the "you banked it" reward.
  cashout(c) {
    const chord = [523.25, 659.25, 783.99, 1046.5]; // C5 E5 G5 C6 — C major
    chord.forEach((f, i) => {
      voice(c, {
        type: 'sine',
        freq: f,
        dur: 0.9,
        attack: 0.004,
        gain: 0.16,
        start: i * 0.045,
        reverb: hifi ? 0.4 : 0.15,
        pan: (i - 1.5) * 0.22,
      });
      // Inharmonic strike partial — the "bell" glint, fast decay.
      voice(c, {
        type: 'sine',
        freq: f * 2.01,
        dur: 0.5,
        attack: 0.002,
        gain: 0.05,
        start: i * 0.045,
        reverb: hifi ? 0.35 : 0,
      });
      if (hifi) {
        // Warm triangle body under each note.
        voice(c, { type: 'triangle', freq: f, dur: 0.32, attack: 0.002, gain: 0.04, start: i * 0.045 });
      }
    });
    // Warm sub gives the chord weight.
    voice(c, { type: 'sine', freq: 261.63, dur: 0.8, attack: 0.01, gain: 0.1 });
    // Sparkle top ringing out in the tail.
    voice(c, { type: 'sine', freq: 2093, dur: 0.7, attack: 0.004, gain: 0.05, start: 0.16, reverb: hifi ? 0.5 : 0.2 });
  },

  // Crash — a deep sub boom + a detuned downward body sweep through a closing
  // lowpass + a filtered noise collapse (and metallic debris on high tier).
  // The pillar falls.
  crash(c) {
    // Deep sub boom.
    voice(c, {
      type: 'sine',
      freq: 110,
      to: 32,
      dur: 0.9,
      attack: 0.004,
      gain: 0.5,
      reverb: hifi ? 0.25 : 0,
    });
    // Body: detuned saw + square sweeping down through a closing filter.
    voice(c, {
      type: 'sawtooth',
      freq: 200,
      to: 38,
      dur: 0.7,
      attack: 0.004,
      gain: 0.26,
      detune: -8,
      filter: { type: 'lowpass', freq: 1800, to: 120, q: 2 },
    });
    voice(c, {
      type: 'square',
      freq: 150,
      to: 34,
      dur: 0.7,
      attack: 0.004,
      gain: 0.14,
      detune: 9,
      filter: { type: 'lowpass', freq: 1400, to: 100 },
    });
    // Filtered noise collapse — the rubble.
    noise(c, {
      dur: 0.6,
      gain: 0.4,
      type: 'lowpass',
      freq: 3000,
      to: 120,
      q: 0.8,
      attack: 0.002,
      color: 'pink',
      reverb: hifi ? 0.3 : 0.1,
    });
    if (hifi) {
      // Metallic debris sweeping down.
      noise(c, { dur: 0.4, gain: 0.1, type: 'bandpass', freq: 2600, to: 400, q: 1.5, attack: 0.001, reverb: 0.3 });
    }
  },
};

/**
 * Play a synthesized cue.
 * @param {'bet'|'tick'|'climb'|'cashout'|'crash'} name
 * @param {{value?:number}} [opts]  extra params (climb uses `value` = multiplier)
 */
export function play(name, opts) {
  if (muted) return;
  // Stay COMPLETELY silent until a real user gesture has unlocked audio.
  // Creating/resuming the context here (as we used to) made every cue emit
  // "The AudioContext was not allowed to start" — hundreds of console errors,
  // because the tower fires climb/crash cues before anyone has clicked.
  // primeAudio() — from a real pointerdown/keydown — is the ONLY unlock path.
  if (!primed || !ctx || ctx.state !== 'running') return;
  const c = ctx;
  const cue = CUES[name];
  if (!cue) return;
  try {
    cue(c, opts);
  } catch {
    /* audio glitch — never let a sound crash the game loop */
  }
}

const sound = { play, setMuted, toggleMute, isMuted, onMuteChange, primeAudio };
export default sound;
