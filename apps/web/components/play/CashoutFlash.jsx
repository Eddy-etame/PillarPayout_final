'use client';
// ============================================================================
// CashoutFlash — the clippable moment.
//
// Before this, winning produced a toast. A toast is not shareable, and for a
// product whose entire cold-start plan is WhatsApp, "nothing worth
// screenshotting" is a growth bug, not a polish bug. This is the payoff frame:
// full-bleed, unmistakable, and — the point — it carries the LOGO and the
// DOMAIN, so a screenshot a player sends to a group chat is an advert we did
// not pay for.
//
//   <CashoutFlash win={{ multiplier, payout, money }} onDone={...} />
//
// `win` is a one-shot: pass a new object to fire, null to stay dormant. Dormant
// costs nothing — the component renders null and registers no timers.
// Mint (--pp-win) is the reserved win colour; gold stays the brand light.
// Honours prefers-reduced-motion (no burst, no scale — the frame still shows,
// because a player who disabled motion still deserves the moment).
// ============================================================================

import { useEffect, useRef, useState } from 'react';
import styles from './CashoutFlash.module.css';

const HOLD_MS = 2800;

export default function CashoutFlash({ win, onDone }) {
  const [shown, setShown] = useState(null);
  const timer = useRef(null);

  useEffect(() => {
    if (!win) return undefined;
    setShown(win);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setShown(null);
      onDone?.();
    }, HOLD_MS);
    return () => clearTimeout(timer.current);
  }, [win, onDone]);

  if (!shown) return null;

  const dismiss = () => {
    clearTimeout(timer.current);
    setShown(null);
    onDone?.();
  };

  return (
    // Not a dialog: it must never steal focus mid-round or trap a player who is
    // already sizing their next bet. It announces politely and gets out of the way.
    <div className={styles.wrap} onClick={dismiss} role="status" aria-live="polite">
      <span className={styles.burst} aria-hidden="true" />
      <div className={styles.card}>
        <span className={styles.label}>ENCAISSÉ</span>
        <strong className={styles.mult}>{shown.multiplier}</strong>
        <span className={styles.payout}>+{shown.payout}</span>

        {/* the part that travels: brand + domain, legible at thumbnail size */}
        <span className={styles.brand} aria-hidden="true">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/brand/icon-transparent-w96.png" alt="" width={22} height={22} />
          <b>PILLARPAYOUT</b>
          <i>pillarpayout.com</i>
        </span>
      </div>
    </div>
  );
}
