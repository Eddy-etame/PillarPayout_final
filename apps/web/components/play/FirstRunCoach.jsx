'use client';
// ============================================================================
// FirstRunCoach — the 3-beat, skippable, French first-run coach for /play.
//
// THE DEFECT THIS FIXES. A stranger landing on /play saw a tower, a bet panel
// and a social rail, and nowhere on the screen was the ONE rule that makes the
// game legible: cash out before it falls. Paid acquisition into a screen a
// newcomer cannot read in three seconds is money burnt.
//
// Three rules govern this thing, in this order:
//
//   1. IT NEVER BLOCKS. The whole layer is `pointer-events: none`; only the
//      card itself takes input. The dimming is a giant spread box-shadow on
//      the spotlight ring — paint, not a hit-target — so the bet controls stay
//      tappable at every step. A player who ignores the coach entirely can
//      place a bet and cash out through it.
//
//   2. IT NEVER COVERS THE PRIMARY ACTION. On a phone MISER/ENCAISSER is
//      `position: sticky` at the bottom of the console — exactly where a
//      bottom sheet lands. While the coach is up it publishes its own height
//      as `--pp-coach-inset` on :root and play.module.css lifts the sticky
//      button by that much. Geometry, not guesswork.
//
//   3. IT NEVER NAGS. Finished OR skipped OR closed → 'pp_coach_seen' in
//      localStorage, forever. The permanent "Comment jouer" affordance in the
//      console header is how you get it back.
//
// It also yields to the age gate: `ready` is false until 18+ has been cleared,
// so the two never fight for the screen. Motion is transform/opacity only and
// every animation is dropped under prefers-reduced-motion.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import styles from './FirstRunCoach.module.css';

export const COACH_KEY = 'pp_coach_seen';

// Anchors are resolved by data attribute, not by ref, so the shared <Button>
// (which does not forward refs) can be a target like anything else.
const STEPS = [
  {
    sel: '[data-coach="tower"]',
    pad: 6,
    eyebrow: 'La tour',
    title: 'Elle monte — et le multiplicateur avec elle.',
    body: 'Plus elle tient, plus votre mise est multipliée. Mais elle peut s’effondrer à tout instant.',
  },
  {
    sel: '[data-coach="stake"]',
    pad: 10,
    eyebrow: 'Votre mise',
    title: 'Choisissez un montant.',
    body: 'Tapez un chiffre ou un raccourci pendant que les mises sont ouvertes, puis validez.',
  },
  {
    sel: '[data-coach="action"]',
    pad: 10,
    eyebrow: 'La seule règle',
    title: 'ENCAISSEZ avant l’effondrement.',
    // The spotlit button follows the round (MISER / ENCAISSER / TROP TARD), so
    // the step says so — it used to say "ENCAISSEZ" over a greyed "TROP TARD".
    body: 'Ce bouton suit le tour : MISER quand les mises sont ouvertes, ENCAISSER pendant la montée. À temps, vous gardez mise × multiplicateur ; une seconde de trop, la mise du tour est perdue.',
  },
];

const reduced = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function alreadySeen() {
  try {
    return localStorage.getItem(COACH_KEY) === '1';
  } catch {
    return true; // no storage → never risk nagging on every load
  }
}

export default function FirstRunCoach({ ready = false, betPlaced = false, onHelp }) {
  const [step, setStep] = useState(-1); // -1 = dormant / done
  const [rect, setRect] = useState(null);
  const cardRef = useRef(null);
  const startedRef = useRef(false);

  // ---- start once, and only once the age gate is out of the way -----------
  useEffect(() => {
    if (!ready || startedRef.current || alreadySeen()) return;
    startedRef.current = true;
    // Let the route settle (WebGL first frame, auth resolve) before speaking.
    const t = setTimeout(() => setStep(0), 900);
    return () => clearTimeout(t);
  }, [ready]);

  const close = useCallback(() => {
    try {
      localStorage.setItem(COACH_KEY, '1');
    } catch {}
    setStep(-1);
    setRect(null);
  }, []);

  const next = useCallback(() => {
    setStep((s) => {
      if (s >= STEPS.length - 1) {
        try {
          localStorage.setItem(COACH_KEY, '1');
        } catch {}
        setRect(null);
        return -1;
      }
      return s + 1;
    });
  }, []);

  // A player who places a bet mid-coach has understood beats 1 and 2 by doing
  // them — jump straight to the one that matters while the round is live.
  useEffect(() => {
    if (betPlaced && step >= 0 && step < 2) setStep(2);
  }, [betPlaced, step]);

  // ---- publish our height so the sticky action button can clear us --------
  useEffect(() => {
    const root = document.documentElement;
    if (step < 0) {
      root.style.removeProperty('--pp-coach-inset');
      return;
    }
    const sync = () => {
      const h = cardRef.current?.getBoundingClientRect().height || 0;
      root.style.setProperty('--pp-coach-inset', `${Math.round(h + 16)}px`);
    };
    sync();
    window.addEventListener('resize', sync);
    return () => {
      window.removeEventListener('resize', sync);
      root.style.removeProperty('--pp-coach-inset');
    };
  }, [step]);

  // ---- spotlight: measure the anchor, and scroll it clear of the card -----
  useEffect(() => {
    if (step < 0) return;
    const sel = STEPS[step].sel;

    const measure = () => {
      const el = document.querySelector(sel);
      if (!el) {
        setRect(null);
        return;
      }
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) {
        setRect(null);
        return;
      }
      setRect({ x: r.left, y: r.top, w: r.width, h: r.height });
    };

    // The free zone is the viewport minus the sticky top bar, minus the card,
    // and — on a phone — minus the sticky MISER/ENCAISSER button, which pins
    // itself above the card and would otherwise land straight on top of the
    // thing we are pointing at. We scroll the anchor into that zone rather
    // than moving the card around, so the card stays where a thumb already is.
    const reveal = () => {
      const el = document.querySelector(sel);
      if (!el) return;
      const cardH = cardRef.current?.getBoundingClientRect().height || 0;
      const top = 72;
      let bottom = window.innerHeight - cardH - 26;
      if (sel !== '[data-coach="action"]') {
        const act = document.querySelector('[data-coach="action"]');
        const ar = act?.getBoundingClientRect();
        if (ar && ar.height && ar.top > window.innerHeight * 0.4) {
          bottom = Math.min(bottom, ar.top - 12);
        }
      }
      if (bottom - top < 60) return;
      const r = el.getBoundingClientRect();
      let delta = 0;
      if (r.height > bottom - top || r.top < top) delta = r.top - top;
      else if (r.bottom > bottom) delta = r.bottom - bottom;
      if (Math.abs(delta) < 8) return;
      window.scrollBy({ top: delta, behavior: reduced() ? 'auto' : 'smooth' });
    };

    let raf = 0;
    const onMove = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    };

    measure();
    reveal();
    // Second pass. The sticky action button is off-screen until the first
    // scroll brings the console up; only then can we see where it pins, so the
    // floor above is only correct on the second look. Both passes are smooth
    // and usually the second is a no-op (delta < 8px → skipped).
    const t1 = setTimeout(() => {
      reveal();
      measure();
    }, 520);
    const t2 = setTimeout(measure, 980);
    window.addEventListener('scroll', onMove, { passive: true });
    window.addEventListener('resize', onMove);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onMove);
      window.removeEventListener('resize', onMove);
    };
  }, [step]);

  // ---- keyboard: Escape dismisses, focus follows the beat ----------------
  useEffect(() => {
    if (step < 0) return;
    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    cardRef.current?.focus({ preventScroll: true });
    return () => document.removeEventListener('keydown', onKey);
  }, [step, close]);

  if (step < 0) return null;
  const s = STEPS[step];
  const last = step === STEPS.length - 1;

  return (
    <div className={styles.layer} role="presentation">
      {rect && (
        <span
          className={styles.ringPos}
          style={{
            width: rect.w + s.pad * 2,
            height: rect.h + s.pad * 2,
            transform: `translate3d(${Math.round(rect.x - s.pad)}px, ${Math.round(
              rect.y - s.pad
            )}px, 0)`,
          }}
          aria-hidden="true"
        >
          <span key={step} className={styles.ring} />
        </span>
      )}

      <section
        ref={cardRef}
        className={styles.card}
        role="dialog"
        aria-labelledby="pp-coach-title"
        aria-describedby="pp-coach-body"
        tabIndex={-1}
      >
        <header className={styles.head}>
          <span className={styles.eyebrow}>{s.eyebrow}</span>
          <span className={styles.count}>
            {step + 1}<i>/{STEPS.length}</i>
          </span>
          <button
            type="button"
            className={styles.x}
            onClick={close}
            aria-label="Fermer le guide"
          >
            ✕
          </button>
        </header>

        <h2 id="pp-coach-title" className={styles.title}>
          {s.title}
        </h2>
        <p id="pp-coach-body" className={styles.body}>
          {s.body}
        </p>

        <div className={styles.foot}>
          <span className={styles.dots} aria-hidden="true">
            {STEPS.map((_, i) => (
              <i key={i} className={i === step ? styles.dotOn : undefined} />
            ))}
          </span>
          <button type="button" className={styles.skip} onClick={close}>
            Passer
          </button>
          <Button variant="gold" onClick={next} className={styles.next}>
            {last ? 'C’est parti' : 'Suivant'}
          </Button>
        </div>

        {onHelp && (
          <button
            type="button"
            className={styles.more}
            onClick={() => {
              close();
              onHelp();
            }}
          >
            Tout lire : comment jouer →
          </button>
        )}
      </section>
    </div>
  );
}
