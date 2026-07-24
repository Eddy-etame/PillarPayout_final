'use client';
// AURUM install prompt. Captures `beforeinstallprompt`, then offers a gold
// "Installer PillarPayout" CTA (shared UI Button). Uses Eddy's real icon PNG.
// Hides once installed or dismissed (dismissal remembered for 14 days).
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui';

const SNOOZE_KEY = 'pp:install-dismissed';
const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

function snoozed() {
  try {
    const ts = Number(localStorage.getItem(SNOOZE_KEY) || 0);
    return ts && Date.now() - ts < SNOOZE_MS;
  } catch (_) {
    return false;
  }
}

export default function InstallPrompt() {
  const [deferred, setDeferred] = useState(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Already installed / running standalone → never show.
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      window.navigator.standalone === true;
    if (standalone || snoozed()) return;

    const onPrompt = (e) => {
      e.preventDefault(); // stop Chrome's default mini-infobar
      setDeferred(e);
      setVisible(true);
    };
    const onInstalled = () => {
      setVisible(false);
      setDeferred(null);
    };

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const install = useCallback(async () => {
    if (!deferred) return;
    setBusy(true);
    try {
      deferred.prompt();
      await deferred.userChoice;
    } catch (_) {
      /* user dismissed the native sheet */
    } finally {
      setBusy(false);
      setVisible(false);
      setDeferred(null);
    }
  }, [deferred]);

  const dismiss = useCallback(() => {
    try {
      localStorage.setItem(SNOOZE_KEY, String(Date.now()));
    } catch (_) {
      /* ignore */
    }
    setVisible(false);
  }, []);

  if (!visible) return null;

  return (
    <div className="pp-install" role="dialog" aria-live="polite" aria-label="Installer PillarPayout">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="pp-install__mark" src="/brand/icon-transparent-w96.png" alt="" width={44} height={44} />
      <div className="pp-install__copy">
        <strong className="pp-install__title">Installer PillarPayout</strong>
        <span className="pp-install__sub">Accès instantané, plein écran, hors-ligne.</span>
      </div>
      <div className="pp-install__actions">
        <Button size="sm" variant="gold" onClick={install} loading={busy}>
          Installer
        </Button>
        <button type="button" className="pp-install__x" onClick={dismiss} aria-label="Plus tard">
          ✕
        </button>
      </div>

      <style jsx>{`
        .pp-install {
          position: fixed;
          left: 50%;
          bottom: calc(env(safe-area-inset-bottom, 0px) + 16px);
          transform: translateX(-50%);
          z-index: 110;
          display: flex;
          align-items: center;
          gap: 14px;
          width: min(440px, calc(100vw - 24px));
          padding: 12px 14px;
          border-radius: var(--pp-r-lg, 18px);
          border: 1px solid var(--pp-line, #242a3b);
          /* Solid translucent fill — this bar is position:fixed above the
             landing's full-viewport WebGL canvas, and a backdrop-filter there
             re-blurs live GPU output every single frame (compositing cliff). */
          background: rgba(18, 20, 29, 0.97);
          box-shadow: var(--pp-shadow-2, 0 18px 44px rgba(0, 0, 0, 0.5)),
            0 0 44px rgba(255, 176, 32, 0.14);
          color: var(--pp-text, #e8eaf2);
          animation: pp-install-in 0.32s cubic-bezier(0.16, 1, 0.3, 1) both;
        }
        .pp-install::before {
          content: '';
          position: absolute;
          inset: 0;
          border-radius: inherit;
          padding: 1px;
          background: linear-gradient(180deg, rgba(255, 210, 90, 0.5), rgba(255, 122, 24, 0));
          -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
          -webkit-mask-composite: xor;
          mask-composite: exclude;
          pointer-events: none;
        }
        .pp-install__mark {
          flex: 0 0 auto;
          display: block;
          object-fit: contain;
          filter: drop-shadow(0 0 12px rgba(255, 176, 32, 0.35));
        }
        .pp-install__copy {
          flex: 1;
          min-width: 0;
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .pp-install__title {
          font-family: var(--pp-font-display, 'Space Grotesk', sans-serif);
          font-weight: 600;
          font-size: 15px;
          line-height: 1.2;
          letter-spacing: -0.01em;
        }
        .pp-install__sub {
          font-size: 12.5px;
          color: var(--pp-text-muted, #9ba0b3);
          line-height: 1.25;
        }
        .pp-install__actions {
          flex: 0 0 auto;
          display: flex;
          align-items: center;
          gap: 6px;
        }
        .pp-install__x {
          width: 30px;
          height: 30px;
          border-radius: var(--pp-r-pill, 999px);
          border: 1px solid var(--pp-line, #242a3b);
          background: transparent;
          color: var(--pp-text-dim, #626983);
          font-size: 14px;
          line-height: 1;
          cursor: pointer;
          transition: color 0.14s ease, border-color 0.14s ease;
        }
        .pp-install__x:hover {
          color: var(--pp-text, #e8eaf2);
          border-color: var(--pp-text-dim, #626983);
        }
        @keyframes pp-install-in {
          from {
            transform: translate(-50%, 14px);
            opacity: 0;
          }
          to {
            transform: translate(-50%, 0);
            opacity: 1;
          }
        }
        @media (prefers-reduced-motion: reduce) {
          .pp-install {
            animation: none;
          }
        }
      `}</style>
    </div>
  );
}
