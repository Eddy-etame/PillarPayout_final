'use client';
// Runtime error boundary for every route under the root layout. Without it a
// thrown render error showed Next's raw fallback. Same language as the 404:
// the readout says what happened, the first button actually retries (reset()
// re-renders the segment), the second always gets the player out.
import { useEffect } from 'react';
import Link from 'next/link';
import styles from './not-found.module.css';

export default function RouteError({ error, reset }) {
  useEffect(() => {
    // Keep the trace for whoever reads the logs; the player never sees it.
    console.error('[route-error]', error?.digest || '', error);
  }, [error]);

  return (
    <main className={`pp-container ${styles.wrap}`}>
      <section className={styles.hero} aria-labelledby="err-title">
        <div className={styles.readout} aria-hidden="true">
          <span className={styles.mult}>
            0.00<small>×</small>
          </span>
          <span className={styles.pill}>Affichage interrompu</span>
        </div>
        <p className="pp-eyebrow">Incident d’affichage</p>
        <h1 id="err-title" className={styles.title}>
          Cette page a cédé.
          <br />
          <span>Pas votre solde.</span>
        </h1>
        <p className={styles.lede}>
          Un élément de la page a échoué à se charger. Les mises et les soldes sont tenus par le serveur, pas
          par cet écran : un affichage qui tombe ne touche pas à votre argent. Réessayez, ou revenez à la salle.
        </p>
        <div className={styles.ctas}>
          <button type="button" onClick={() => reset()} className="pp-btn pp-btn--gold pp-btn--lg">
            Réessayer
          </button>
          <Link href="/play" className="pp-btn pp-btn--ghost pp-btn--lg">
            Rejoindre la salle
          </Link>
        </div>
      </section>
    </main>
  );
}
