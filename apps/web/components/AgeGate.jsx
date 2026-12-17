'use client';
// ============================================================================
// AgeGate — the 18+ interstitial that stands in front of the DÉMO.
//
// PillarPayout is real-money gambling; even the free demo must not open to a
// minor. This gate captures a real date of birth, enforces >= 18 client-side
// (isAdultDob — the same audited rule the signup form and the DB trigger use),
// and PERSISTS the result so a returning adult is never nagged again. The DOB it
// captures is also stashed (AGE_STORAGE.dob) so an in-game demo→signup keeps the
// answer instead of asking twice.
//
// Self-contained: reads/writes its own localStorage, renders nothing once the
// gate is cleared. Mount it and forget it.
// ============================================================================
import { useEffect, useRef, useState } from 'react';
import { useFocusTrap } from '@/components/ui/useFocusTrap';
import { Button } from '@/components/ui';
import { ageFromDob, isAdultDob, AGE_STORAGE } from '@/lib/validation';
import styles from './AgeGate.module.css';

// `onCleared` fires the moment the gate is satisfied (on this visit or on a
// previous one). /play uses it to know when the screen is free — the first-run
// coach must never fight the 18+ check for the same pixels.
export default function AgeGate({ active = true, onCleared }) {
  const [mounted, setMounted] = useState(false);
  const [cleared, setCleared] = useState(true); // assume cleared until we read storage (no SSR flash)
  const [dob, setDob] = useState('');
  const [error, setError] = useState('');
  const [todayIso, setTodayIso] = useState('');

  // Read persisted state on mount only (avoids hydration mismatch).
  useEffect(() => {
    setMounted(true);
    setTodayIso(new Date().toISOString().slice(0, 10));
    try {
      setCleared(localStorage.getItem(AGE_STORAGE.ok) === '1');
    } catch {
      setCleared(false);
    }
  }, []);

  const open = mounted && active && !cleared;

  // Tell the host once the screen is ours to use.
  useEffect(() => {
    if (mounted && cleared) onCleared?.();
  }, [mounted, cleared, onCleared]);

  // Lock body scroll while the gate is up.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Keyboard focus stays on the gate while it is up (it is a modal dialog).
  const cardRef = useRef(null);
  useFocusTrap(cardRef, open);

  if (!open) return null;

  const confirm = (e) => {
    e?.preventDefault();
    setError('');
    if (!dob) {
      setError('Veuillez indiquer votre date de naissance.');
      return;
    }
    const age = ageFromDob(dob);
    if (age === null) {
      setError('Entrez une date de naissance valide.');
      return;
    }
    if (!isAdultDob(dob)) {
      setError('Accès réservé aux 18 ans et plus. Vous ne pouvez pas continuer.');
      return;
    }
    try {
      localStorage.setItem(AGE_STORAGE.ok, '1');
      localStorage.setItem(AGE_STORAGE.dob, dob);
    } catch {}
    setCleared(true);
  };

  const leave = () => {
    // Under-age / decline → send them away from the game.
    window.location.href = '/';
  };

  return (
    <div className={styles.overlay} role="presentation">
      <form
        ref={cardRef}
        className={styles.card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="agegate-title"
        onSubmit={confirm}
      >
        {/* Real logo PNG — never SVG/CSS (foundation rule). */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className={styles.mark}
          src="/brand/icon-transparent-w96.png"
          alt=""
          width={44}
          height={44}
          aria-hidden="true"
        />
        <span className={styles.eyebrow}>Vérification de l’âge</span>
        <h2 id="agegate-title" className={styles.title}>
          Avez-vous 18 ans ou plus&nbsp;?
        </h2>
        <p className={styles.body}>
          PillarPayout est un jeu d’argent réel. Confirmez votre date de naissance pour
          accéder à la démo comme au jeu.
        </p>

        <div className={`pp-field ${styles.field}`}>
          <label className="pp-label" htmlFor="agegate-dob">
            Date de naissance
          </label>
          <input
            id="agegate-dob"
            className="pp-input"
            type="date"
            autoComplete="bday"
            max={todayIso || undefined}
            min="1900-01-01"
            value={dob}
            onChange={(e) => setDob(e.target.value)}
            aria-describedby={error ? 'agegate-error' : undefined}
            autoFocus
            required
          />
        </div>

        {error && (
          <div className={styles.alert} id="agegate-error" role="alert">
            <span className={styles.alertIcon} aria-hidden="true">⚠</span>
            <span>{error}</span>
          </div>
        )}

        <div className={styles.actions}>
          <Button type="submit" variant="gold" size="lg" block>
            Entrer
          </Button>
          <button type="button" className={styles.leave} onClick={leave}>
            J’ai moins de 18 ans — quitter
          </button>
        </div>

        <p className={styles.legal}>
          <b>18+</b>. Jouez de manière responsable. En continuant, vous confirmez avoir
          l’âge légal pour jouer.
        </p>
      </form>
    </div>
  );
}
