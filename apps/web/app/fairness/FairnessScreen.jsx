'use client';
/* AURUM — Équité prouvable (Provably-Fair).
   Explains the commit–reveal model and the transparent house edge, then lets
   ANYONE recompute a round's crash point in their own browser.

   The verifier below MIRRORS packages/engine/src/provablyFair.js EXACTLY —
   same HMAC-SHA256 keyed by the server seed over `${clientSeed}:${nonce}`, same
   52-bit float, same crash formula, same constants. It uses the browser Web
   Crypto API (SubtleCrypto) instead of node:crypto so it can run client-side.
   It is a read-only checker: it can only recompute what the server already
   committed to. It cannot, and does not, change any outcome. Keeping these
   constants in lock-step with the engine is what makes "provably fair" real.

   MOTION LAYER: cinematic scroll narrative on the Foundation scroll utils
   (useScrollReveal for discrete reveals, useScrollEffect for the continuous
   scrubbed values — see useFairnessScrollChrome below) + useDeviceTier for
   adaptivity — a fixed gold scroll rail, hero parallax + reveal, a rolling
   count-up that lands on the monumental crash value, count-up math tiles, and a
   commit–reveal ladder whose three steps IGNITE one after another as a gold rail
   fills beside them. All transform/opacity, gated by tier + reduced motion. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useDeviceTier } from '@/hooks/useDeviceTier';
import {
  useScrollReveal,
  useScrollEffect,
  pageProgress,
  viewportProgress,
  elementProgress,
} from '@/hooks/useScrollReveal';
import { Button, Badge, Input, useToast } from '@/components/ui';
import { formatMultiplier, formatNumber } from '@/lib/format';
import PayoutProof from './PayoutProof';
import s from './fairness.module.css';

const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));

// ── Engine constants — MUST match @pillarpayout/engine ──────────────────────
const DEFAULT_HOUSE_EDGE = 0.1; // 10 %
const MAX_MULTIPLIER = 10000;

// ── Web Crypto mirror of the engine (identical algorithm) ───────────────────
const enc = new TextEncoder();
const toHex = (buf) =>
  Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

async function sha256Hex(msg) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(String(msg)));
  return toHex(digest);
}

async function hmacSha256Hex(keyStr, msgStr) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(String(keyStr)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(String(msgStr)));
  return toHex(sig);
}

async function getFloat(serverSeed, clientSeed, nonce) {
  const hmac = await hmacSha256Hex(serverSeed, `${clientSeed}:${nonce}`);
  const r = parseInt(hmac.slice(0, 13), 16); // top 52 bits
  return r / 2 ** 52; // [0, 1)
}

function crashPointFromFloat(u, houseEdge = DEFAULT_HOUSE_EDGE, maxMultiplier = MAX_MULTIPLIER) {
  const raw = (1 - houseEdge) / (1 - u);
  let crash = Math.floor(raw * 100) / 100;
  if (!Number.isFinite(crash) || crash < 1) crash = 1.0;
  if (crash > maxMultiplier) crash = maxMultiplier;
  return crash;
}

const randHex = (bytes = 32) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

// A real, self-consistent example (its hash + crash verify out of the box).
const EXAMPLE = {
  serverSeed: 'a1f4c0b2e7d84936f150ab6c9d2e3f7081b4c5d6e7f8091a2b3c4d5e6f708192',
  serverSeedHash: 'f8b69dc709521778a5e51cd441d868f6d92712dad7bc24bb7711b15fed75e8a1',
  clientSeed: 'joueur-cameroun-237',
  nonce: '42',
};

const STEPS = [
  {
    k: 'Engagement',
    t: 'Engagement',
    body: (
      <>
        Avant le tour, le serveur tire une graine secrète et publie son empreinte{' '}
        <code>SHA-256(serverSeed)</code>. Le hash est public ; la graine, impossible à en déduire.
      </>
    ),
  },
  {
    k: 'Entropie',
    t: 'Votre entropie',
    body: (
      <>
        Vous fournissez votre propre <code>clientSeed</code>, et un <code>nonce</code>{' '}
        s&apos;incrémente à chaque tour. Le serveur ne contrôle pas votre part de l&apos;aléa.
      </>
    ),
  },
  {
    k: 'Révélation',
    t: 'Révélation',
    body: (
      <>
        Après le tour, la graine serveur est révélée. Vous vérifiez son hash puis recalculez le
        crash. Concordance = aucun truquage possible, jamais.
      </>
    ),
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// Motion primitives (module scope so they aren't re-created every render)
// ─────────────────────────────────────────────────────────────────────────────

/** Reveal-on-enter wrapper using the Foundation hook + global .pp-reveal CSS. */
function Reveal({ as: Tag = 'div', variant = '', stagger = false, className = '', threshold = 0.18, elRef, children, ...rest }) {
  const { ref, revealed } = useScrollReveal({ threshold });
  // `elRef` is an optional second handle on the same node, for callers that
  // write a scroll-driven transform onto it without going through React.
  const setRefs = useCallback(
    (node) => {
      ref.current = node;
      if (elRef) elRef.current = node;
    },
    [ref, elRef]
  );
  const cls = ['pp-reveal', variant, stagger ? 'pp-reveal--stagger' : '', revealed ? 'is-in' : '', className]
    .filter(Boolean)
    .join(' ');
  return (
    <Tag ref={setRefs} className={cls} {...rest}>
      {children}
    </Tag>
  );
}

/** rAF count-up that runs the first time it scrolls into view. */
function CountNumber({ value, format, className, reduced }) {
  const { ref, revealed } = useScrollReveal({ threshold: 0.5 });
  const [val, setVal] = useState(0);
  const done = useRef(false);
  useEffect(() => {
    if (!revealed || done.current) return;
    if (reduced || !Number.isFinite(value)) {
      setVal(value);
      done.current = true;
      return;
    }
    const t0 = performance.now();
    const dur = 1500;
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    let raf = 0;
    const tick = (now) => {
      const p = clamp((now - t0) / dur);
      setVal(value * ease(p));
      if (p < 1) raf = requestAnimationFrame(tick);
      else done.current = true;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [revealed, value, reduced]);
  return (
    <span ref={ref} className={className}>
      {format ? format(val) : Math.round(val)}
    </span>
  );
}

/** Rolling number that eases toward `value` every time it changes (the slot-land). */
function useRolling(value, reduced) {
  const [val, setVal] = useState(Number.isFinite(value) ? value : 0);
  const from = useRef(0);
  useEffect(() => {
    if (!Number.isFinite(value)) return;
    if (reduced) {
      setVal(value);
      from.current = value;
      return;
    }
    const start = from.current;
    const t0 = performance.now();
    const dur = 900;
    const ease = (t) => 1 - Math.pow(1 - t, 3);
    let raf = 0;
    const tick = (now) => {
      const p = clamp((now - t0) / dur);
      const v = start + (value - start) * ease(p);
      setVal(v);
      if (p < 1) raf = requestAnimationFrame(tick);
      else from.current = value;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, reduced]);
  return val;
}

/**
 * Every scroll-driven visual on this page — the top rail, the two hero parallax
 * layers and the commit–reveal ladder fill — is written straight to the DOM from
 * one rAF-throttled listener, with NO React state.
 *
 * This page used to run three separate per-frame setState hooks (usePageProgress
 * + useViewportScroll + useScrollProgress). Each one re-rendered the ENTIRE
 * fairness page — the verifier form, the proof output, every ladder step — on
 * every animation frame of the scroll, just to nudge four transforms. Measured
 * at ~1.0 React commits per frame before this change.
 *
 * @param {number} k parallax intensity (0 = off under reduced motion)
 */
function useFairnessScrollChrome(k) {
  const railRef = useRef(null);
  const titleRef = useRef(null);
  const specRef = useRef(null);
  const ladderRef = useRef(null);
  const ladderFillRef = useRef(null);
  const kRef = useRef(k);
  kRef.current = k;

  useScrollEffect(() => {
    railRef.current?.style.setProperty('--p', String(pageProgress()));

    const kk = kRef.current;
    const hp = viewportProgress();
    if (titleRef.current) {
      titleRef.current.style.transform = kk ? `translate3d(0, ${hp * -14 * kk}px, 0)` : '';
    }
    if (specRef.current) {
      specRef.current.style.transform = kk ? `translate3d(0, ${hp * -34 * kk}px, 0)` : '';
    }

    if (ladderFillRef.current) {
      const fill = clamp((elementProgress(ladderRef.current) - 0.12) / 0.62);
      ladderFillRef.current.style.transform = `scaleY(${fill})`;
    }
  }, []);

  return { railRef, titleRef, specRef, ladderRef, ladderFillRef };
}

/** One commit–reveal step that ignites (stroke → solid gold) as it enters. */
function LadderStep({ i, step }) {
  const { ref, revealed } = useScrollReveal({ threshold: 0.55 });
  return (
    <li ref={ref} className={`${s.step} pp-reveal pp-reveal--up ${revealed ? 'is-in' : ''}`} data-lit={revealed ? 'true' : 'false'}>
      <span className={s.stepNum}>{String(i + 1).padStart(2, '0')}</span>
      <div className={s.stepText}>
        <h3 className={s.stepTitle}>{step.t}</h3>
        <p className={s.stepBody}>{step.body}</p>
      </div>
    </li>
  );
}

export default function FairnessScreen({ maxRoundExposure }) {
  const toast = useToast();
  const tier = useDeviceTier();
  const [serverSeed, setServerSeed] = useState(EXAMPLE.serverSeed);
  const [serverSeedHash, setServerSeedHash] = useState(EXAMPLE.serverSeedHash);
  const [clientSeed, setClientSeed] = useState(EXAMPLE.clientSeed);
  const [nonce, setNonce] = useState(EXAMPLE.nonce);

  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  const rtp = useMemo(() => Math.round((1 - DEFAULT_HOUSE_EDGE) * 100), []);
  const edgePct = useMemo(() => Math.round(DEFAULT_HOUSE_EDGE * 100), []);

  // Parallax intensity: off under reduced motion, softened on low tier.
  const k = tier.reducedMotion ? 0 : tier.isHigh ? 1 : 0.5;
  const { railRef, titleRef, specRef, ladderRef, ladderFillRef } = useFairnessScrollChrome(k);

  const verify = useCallback(async () => {
    if (!serverSeed.trim()) {
      toast.error('Renseignez la graine serveur (server seed) révélée.');
      return;
    }
    setBusy(true);
    try {
      const recomputedHash = await sha256Hex(serverSeed.trim());
      const commitmentValid = serverSeedHash.trim()
        ? recomputedHash === serverSeedHash.trim().toLowerCase()
        : null;
      const u = await getFloat(serverSeed.trim(), clientSeed, String(nonce).trim() || '0');
      const crashPoint = crashPointFromFloat(u);
      setResult({ recomputedHash, commitmentValid, u, crashPoint });
      if (commitmentValid === false) {
        toast.error('La graine ne correspond pas au hash annoncé.');
      } else {
        toast.success('Tour recalculé dans votre navigateur.');
      }
    } catch (e) {
      toast.error('Vérification impossible sur cet appareil.');
    } finally {
      setBusy(false);
    }
  }, [serverSeed, serverSeedHash, clientSeed, nonce, toast]);

  // Compute the example once on mount so the page opens on a valid proof.
  useEffect(() => {
    verify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const demoRound = useCallback(async () => {
    const ss = randHex(32);
    const hash = await sha256Hex(ss);
    setServerSeed(ss);
    setServerSeedHash(hash);
    setClientSeed(`ma-graine-${randHex(3)}`);
    setNonce(String(Math.floor(Math.random() * 1000)));
    setResult(null);
    toast.info('Tour de démonstration généré. Vérifiez-le.');
  }, [toast]);

  const bust = result && result.crashPoint <= 1;
  const rolledCrash = useRolling(result ? result.crashPoint : NaN, tier.reducedMotion);

  return (
    <main className={s.page}>
      {/* fixed gold scroll-progress rail — --p written via ref, never re-rendered */}
      <div ref={railRef} className="pp-scrollbar" aria-hidden="true" />

      {/* ══ HERO — editorial, asymmetric ══ */}
      <section className={`pp-atmos ${s.hero}`}>
        <div className="pp-container">
          <div className={s.heroGrid}>
            <Reveal className={s.heroMain} variant="pp-reveal--up" elRef={titleRef}>
              <p className={s.kicker}>
                <span className={s.kickerIndex}>01</span>Équité prouvable
              </p>
              <h1 className={s.title}>
                Ne nous croyez&nbsp;pas.
                <br />
                <span className="pp-gold-text">Vérifiez.</span>
              </h1>
              <p className={s.lead}>
                Chaque tour est fixé <b>avant</b> votre mise, scellé par un hash public. Après le
                tour, la graine est révélée — et vous recalculez le résultat vous-même, ici, dans
                votre navigateur. Aucun serveur. Aucune confiance requise.
              </p>
              <div className={s.meta}>
                <Badge tone="mint" dot>Provablement équitable</Badge>
                <Badge tone="gold">Avantage {edgePct}%</Badge>
                <Badge tone="gold">RTP {rtp}%</Badge>
              </div>
              {/* Second half of trust: the verifier proves the round; the payout
                  proof section proves the money actually leaves. */}
              <p className={s.jump}>
                Et pour l&apos;autre moitié de la confiance —{' '}
                <a href="#paiements" className={s.jumpLink}>
                  est-ce qu&apos;ils paient&nbsp;? Voir les délais de retrait réels
                </a>
              </p>
            </Reveal>

            {/* Technical spec strip — asymmetric right rail */}
            <Reveal as="aside" className={s.spec} variant="pp-reveal--left" stagger aria-hidden="true" elRef={specRef}>
              <div className={s.specRow}>
                <span className={s.specK}>Modèle</span>
                <span className={s.specV}>Commit–Reveal</span>
              </div>
              <div className={s.specRow}>
                <span className={s.specK}>Aléa</span>
                <span className={s.specV}>HMAC-SHA256</span>
              </div>
              <div className={s.specRow}>
                <span className={s.specK}>Avantage</span>
                <span className={s.specV}>{edgePct}% · affiché</span>
              </div>
              <div className={s.specRow}>
                <span className={s.specK}>RTP</span>
                <span className={s.specV}>{rtp}%</span>
              </div>
              <div className={s.specRow}>
                <span className={s.specK}>Plafond</span>
                <span className={s.specV}>10 000×</span>
              </div>
            </Reveal>
          </div>
        </div>
      </section>

      {/* ══ VERIFIER — the hero instrument ══ */}
      <section className={s.section} id="verificateur">
        <div className="pp-container">
          <Reveal as="header" className={s.sectionHead} variant="pp-reveal--up">
            <span className={s.index}>02</span>
            <div className={s.sectionHeadText}>
              <h2 className={s.h2}>Le vérificateur</h2>
              <p className={s.kick}>
                Collez les données d&apos;un tour. Le calcul s&apos;exécute entièrement sur votre
                appareil — même algorithme, mêmes constantes que le moteur qui a produit le résultat.
              </p>
            </div>
          </Reveal>

          <div className={s.verifier}>
            {/* Left — inputs */}
            <Reveal className={s.vForm} variant="pp-reveal--up">
              <div className={s.grid2}>
                <Input
                  label="Graine serveur (révélée)"
                  value={serverSeed}
                  onChange={(e) => setServerSeed(e.target.value)}
                  spellCheck={false}
                  placeholder="server seed (hex)"
                />
                <Input
                  label="Hash annoncé (optionnel)"
                  value={serverSeedHash}
                  onChange={(e) => setServerSeedHash(e.target.value)}
                  spellCheck={false}
                  placeholder="SHA-256 du server seed"
                />
                <Input
                  label="Votre graine client"
                  value={clientSeed}
                  onChange={(e) => setClientSeed(e.target.value)}
                  spellCheck={false}
                  placeholder="client seed"
                />
                <Input
                  label="Nonce (n° du tour)"
                  inputMode="numeric"
                  value={nonce}
                  onChange={(e) => setNonce(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="0"
                />
              </div>
              <div className={s.verifyActions}>
                <Button variant="gold" onClick={verify} loading={busy}>
                  {busy ? 'Calcul…' : 'Vérifier ce tour'}
                </Button>
                <Button variant="ghost" onClick={demoRound}>
                  Générer un tour de démo
                </Button>
              </div>
            </Reveal>

            {/* Right — monumental result */}
            <Reveal className={`${s.vResult} ${bust ? s.vResultBust : ''}`.trim()} variant="pp-reveal--scale">
              <div className={s.vResultHead}>
                <span className={s.kvKey}>Point de crash recalculé</span>
                {result?.commitmentValid === true && (
                  <Badge tone="mint" dot>Engagement vérifié</Badge>
                )}
                {result?.commitmentValid === false && (
                  <Badge tone="crash" dot>Hash non concordant</Badge>
                )}
                {result?.commitmentValid === null && <Badge tone="gold">Hash non fourni</Badge>}
              </div>

              <div className={`${s.crashValue} ${bust ? s.bust : ''}`.trim()}>
                {result ? formatMultiplier(rolledCrash) : '—'}
              </div>

              {result && (
                <>
                  <div className={s.kv}>
                    <div className={s.kvRow}>
                      <span className={s.kvKey}>Hash recalculé</span>
                      <span
                        className={`${s.kvVal} ${
                          result.commitmentValid === true
                            ? s.matchOk
                            : result.commitmentValid === false
                              ? s.matchBad
                              : ''
                        }`.trim()}
                      >
                        {result.recomputedHash}
                      </span>
                    </div>
                    <div className={s.kvRow}>
                      <span className={s.kvKey}>Float dérivé (u)</span>
                      <span className={s.kvVal}>{result.u.toFixed(15)}</span>
                    </div>
                  </div>
                  <p className={s.note}>
                    Si le hash recalculé correspond à celui annoncé <b>avant</b> le tour, la graine
                    n&apos;a pas pu être modifiée après votre mise. Le résultat est authentique.
                  </p>
                </>
              )}
            </Reveal>
          </div>
        </div>
      </section>

      {/* ══ COMMIT–REVEAL — vertical, oversized numerals (the ascent) ══ */}
      <section className={s.section}>
        <div className="pp-container">
          <Reveal as="header" className={s.sectionHead} variant="pp-reveal--up">
            <span className={s.index}>03</span>
            <div className={s.sectionHeadText}>
              <h2 className={s.h2}>Comment ça marche</h2>
              <p className={s.kick}>
                Le modèle engagement–révélation rend la triche mathématiquement impossible : le
                serveur s&apos;engage sur un résultat qu&apos;il ignore encore votre part, et ne
                peut plus le changer.
              </p>
            </div>
          </Reveal>

          <div ref={ladderRef} className={s.ladder}>
            <span className={s.ladderRail} aria-hidden="true">
              <span ref={ladderFillRef} className={s.ladderFill} />
            </span>
            <ol className={s.steps}>
              {STEPS.map((step, i) => (
                <LadderStep key={step.k} i={i} step={step} />
              ))}
            </ol>
          </div>
        </div>
      </section>

      {/* ══ THE MATH — monumental ══ */}
      <section className={s.section}>
        <div className="pp-container">
          <Reveal as="header" className={s.sectionHead} variant="pp-reveal--up">
            <span className={s.index}>04</span>
            <div className={s.sectionHeadText}>
              <h2 className={s.h2}>La formule</h2>
              <p className={s.kick}>
                L&apos;avantage de la maison est une <b>constante unique et affichée</b>. Aucune
                manipulation par mise ou par joueur — changer l&apos;avantage change toute la
                distribution, de façon transparente.
              </p>
            </div>
          </Reveal>

          <div className={s.mathGrid}>
            <Reveal className={s.formula} variant="pp-reveal--right">
              <div className={s.fLine}>
                <span className={s.c}>float dérivé du tour</span>
                <div className={s.fCode}>
                  u = <span className={s.fFn}>HMAC_SHA256</span>(<span className={s.k}>serverSeed</span>,
                  clientSeed:nonce)<span className={s.dim}>[0..52]</span> / 2
                  <sup>52</sup>
                </div>
              </div>
              <div className={s.fRule} />
              <div className={s.fLine}>
                <span className={s.c}>point de crash</span>
                <div className={s.fCode}>
                  crash = <span className={s.fFn}>max</span>(1.00,{' '}
                  <span className={s.fFn}>floor</span>(<span className={s.k}>(1 − a)</span> / (1 − u)))
                </div>
              </div>
            </Reveal>

            <Reveal className={s.mathTiles} variant="pp-reveal--left" stagger>
              <div className={s.mtile} style={{ '--i': 0 }}>
                <span className={s.mtileK}>Avantage maison</span>
                <span className={s.mtileV}>
                  <CountNumber value={edgePct} reduced={tier.reducedMotion} format={(v) => `${Math.round(v)}%`} />
                </span>
                <span className={s.mtileSub}>Constante affichée</span>
              </div>
              <div className={s.mtile} style={{ '--i': 1 }}>
                <span className={s.mtileK}>RTP joueur</span>
                <span className={`${s.mtileV} ${s.mint}`}>
                  <CountNumber value={rtp} reduced={tier.reducedMotion} format={(v) => `${Math.round(v)}%`} />
                </span>
                <span className={s.mtileSub}>Pour toute cible</span>
              </div>
              <div className={s.mtile} style={{ '--i': 2 }}>
                <span className={s.mtileK}>P(crash ≥ x)</span>
                <span className={s.mtileV}>(1−a)/x</span>
                <span className={s.mtileSub}>Loi de distribution</span>
              </div>
              <div className={s.mtile} style={{ '--i': 3 }}>
                <span className={s.mtileK}>Multiplicateur max</span>
                <span className={s.mtileV}>
                  <CountNumber
                    value={MAX_MULTIPLIER}
                    reduced={tier.reducedMotion}
                    format={(v) => `${formatNumber(v)}×`}
                  />
                </span>
                <span className={s.mtileSub}>Plafond d&apos;exposition</span>
              </div>
            </Reveal>
          </div>

          <p className={s.note}>
            Propriétés prouvables, couvertes par les tests du moteur :{' '}
            <code>P(crash ≥ x) = (1 − a) / x</code>, <code>E[gain | cashout @x] = 1 − a</code>, et{' '}
            <code>P(crash = 1.00) = a</code>. Aucune autre variable cachée n&apos;existe.
          </p>
        </div>
      </section>

      {/* ══ PAYOUT PROOF — "et nous payons" (times & counts, never amounts) ══ */}
      <PayoutProof maxRoundExposure={maxRoundExposure} />

      {/* ══ CTA ══ */}
      <section className={`pp-atmos ${s.cta}`}>
        <div className="pp-container">
          <Reveal className={s.ctaInner} variant="pp-reveal--up">
            <h2 className={s.ctaTitle}>
              De l&apos;argent réel. Des règles <span className="pp-gold-text">vérifiables.</span>
            </h2>
            <p className={s.ctaLead}>
              Changez votre graine client quand vous voulez, vérifiez chaque tour de votre
              historique. Pas des promesses — des mathématiques que vous contrôlez.
            </p>
            <div className={s.ctaActions}>
              <Link href="/play" className="pp-btn pp-btn--gold pp-btn--lg">
                Jouer maintenant
              </Link>
              <Link href="/legal#terms" className="pp-btn pp-btn--ghost pp-btn--lg">
                Conditions &amp; argent réel
              </Link>
            </div>
          </Reveal>
        </div>
      </section>
    </main>
  );
}
