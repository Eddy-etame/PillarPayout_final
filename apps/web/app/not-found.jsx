// The 404, in the product's own language. It used to be Next's default — a
// white-grey page saying "This page could not be found." in English, with no
// logo and no way back — on a French, dark, trust-first product. Every mistyped
// link and every stale share landed there.
//
// It now reads like the game: a crashed readout, a sentence in the pillar's
// metaphor, and two exits. Below, the room's REAL last crash points (the public
// `rounds` record, written only after each reveal) so a dead end turns back into
// the live room. If the record can't be read, that strip simply isn't shown —
// never a placeholder.
import Link from 'next/link';
import LastFalls from './LastFalls';
import styles from './not-found.module.css';

export const metadata = {
  title: 'Page introuvable',
  robots: { index: false, follow: true },
};

export default function NotFound() {
  return (
    <main className={`pp-container ${styles.wrap}`}>
      <section className={styles.hero} aria-labelledby="nf-title">
        <div className={styles.readout} aria-hidden="true">
          <span className={styles.mult}>
            4.04<small>×</small>
          </span>
          <span className={styles.pill}>Adresse effondrée</span>
        </div>
        <p className="pp-eyebrow">Erreur 404 · altitude inconnue</p>
        <h1 id="nf-title" className={styles.title}>
          Cette tour
          <br />
          <span>n’a jamais été bâtie.</span>
        </h1>
        <p className={styles.lede}>
          L’adresse demandée n’existe pas — ou plus. Les vraies tours, elles, montent en ce moment même dans
          la salle.
        </p>
        <div className={styles.ctas}>
          <Link href="/play" className="pp-btn pp-btn--gold pp-btn--lg">
            Rejoindre la salle →
          </Link>
          <Link href="/" className="pp-btn pp-btn--ghost pp-btn--lg">
            Retour à l’accueil
          </Link>
        </div>
      </section>

      <LastFalls />

      <nav className={styles.more} aria-label="Pages utiles">
        <Link href="/fairness">Vérifier un tour</Link>
        <Link href="/support">Aide &amp; contact</Link>
        <Link href="/legal">Conditions</Link>
      </nav>
    </main>
  );
}
