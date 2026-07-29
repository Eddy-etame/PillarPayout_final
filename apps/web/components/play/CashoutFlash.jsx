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
//   <CashoutFlash win={{ multiplier, payout }} code="ab12cd" onDone={...} />
//
// `win` is a one-shot: pass a new object to fire, null to stay dormant. Dormant
// costs nothing — the component renders null and registers no timers.
// Mint (--pp-win) is the reserved win colour; gold stays the brand light.
// Honours prefers-reduced-motion (no burst, no scale — the frame still shows,
// because a player who disabled motion still deserves the moment).
//
// THE SHARE ACTION. A screenshot only travels if the player is already the kind
// of person who screenshots. The button removes that filter: one tap opens the
// Android share sheet with the message pre-written and the player's /r/<code>
// link inside, so a win forwarded to a group chat arrives ATTRIBUTED — the
// click lands in referral_clicks, not in the void a `?ref=` would leave.
//
// Two consequences on the frame itself, both deliberate:
//   • the hold is longer when the button is there (2.8s is not enough time to
//     see a number, feel it, and aim a thumb), and ANY touch on the actions row
//     freezes the frame outright — a still frame is also a better screenshot;
//   • the button sits BELOW the brand line, outside the block that travels, so
//     the advert (multiplier · payout · logo · domain) is never crowded by UI.
// ============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/ui';
import { track } from '@/lib/analytics';
import { buildWinShare, canNativeShare, shareOrCopy } from '@/lib/share';
import styles from './CashoutFlash.module.css';

// Was 2800ms when the frame was a pure flash. With a share button it is a
// TARGET, not just a flash, and it has to outlive the reflex "did I just win?"
// pause before a thumb can find the pill.
const HOLD_MS = 5200;

export default function CashoutFlash({ win, code, demo = false, onDone }) {
  const [shown, setShown] = useState(null);
  const [held, setHeld] = useState(false); // the player reached for it → stop the clock
  const timer = useRef(null);
  const toast = useToast();

  useEffect(() => {
    if (!win) return undefined;
    setShown(win);
    setHeld(false);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setShown(null);
      onDone?.();
    }, HOLD_MS);
    return () => clearTimeout(timer.current);
  }, [win, onDone]);

  const dismiss = useCallback(() => {
    clearTimeout(timer.current);
    setShown(null);
    onDone?.();
  }, [onDone]);

  // Freeze the frame the moment the player engages with the actions row: the
  // share sheet is a separate window, and a frame that vanished behind it would
  // dump the player back on a plain board with no idea what just happened.
  const hold = useCallback(() => {
    clearTimeout(timer.current);
    setHeld(true);
  }, []);

  const onShare = useCallback(
    async (e) => {
      e.stopPropagation(); // the card itself dismisses — the button must not
      hold();
      const payload = buildWinShare({
        multiplier: shown?.multiplier,
        payout: shown?.payout,
        code,
        demo,
      });
      track('share_win_click', { demo, has_code: Boolean(code), native: canNativeShare() });
      const result = await shareOrCopy(payload, { where: 'cashout_flash' });
      if (result === 'copied') toast.success('Message et lien copiés — collez-les sur WhatsApp.');
      else if (result === 'failed') toast.error('Partage impossible sur cet appareil.');
      if (result === 'shared') dismiss();
    },
    [shown, code, demo, hold, dismiss, toast]
  );

  if (!shown) return null;

  return (
    // Not a dialog: it must never steal focus mid-round or trap a player who is
    // already sizing their next bet. It announces politely and gets out of the way.
    <div className={styles.wrap} onClick={dismiss} role="status" aria-live="polite">
      <span className={styles.burst} aria-hidden="true" />
      <div className={styles.card}>
        <span className={styles.label}>ENCAISSÉ{demo ? ' · DÉMO' : ''}</span>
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

      {/* Outside .card on purpose — see the header note: the advert stays clean. */}
      <div className={styles.actions} onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          className={styles.shareBtn}
          onClick={onShare}
          onPointerDown={hold}
          onFocus={hold}
        >
          <span className={styles.shareIcon} aria-hidden="true">
            {/* the universal share glyph — no wordmark of a third party on our frame */}
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="18" cy="5" r="3" />
              <circle cx="6" cy="12" r="3" />
              <circle cx="18" cy="19" r="3" />
              <path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4" />
            </svg>
          </span>
          Partager ce gain
        </button>
        <button type="button" className={styles.dismissBtn} onClick={dismiss}>
          {held ? 'Fermer' : 'Continuer'}
        </button>
      </div>
    </div>
  );
}
