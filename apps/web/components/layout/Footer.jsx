// AURUM Footer — real logo mark, links, and the provably-fair / responsible-play line.
import Link from 'next/link';

const LINKS = [
  { href: '/play', label: 'Jouer' },
  { href: '/fairness', label: 'Équité prouvable' },
  // Public payout proof — measured withdrawal times and counts (never amounts).
  { href: '/fairness#paiements', label: 'Délais de retrait' },
  { href: '/wallet', label: 'Dépôt & Retrait' },
  { href: '/profile', label: 'Mon compte' },
  { href: '/support', label: 'Support' },
  { href: '/legal#terms', label: 'Conditions' },
  { href: '/legal#responsible', label: 'Jeu responsable' },
];

export default function Footer() {
  const year = new Date().getFullYear();
  return (
    <footer className="pp-footer">
      <div className="pp-footer__inner">
        <div className="pp-footer__top">
          <Link href="/" className="pp-brand" aria-label="PillarPayout — accueil">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {/* Always below the fold — never worth a request during first paint. */}
            <img
              className="pp-footer__mark"
              src="/brand/icon-transparent-w96.png"
              alt=""
              width={26}
              height={26}
              loading="lazy"
              decoding="async"
            />
            <span className="pp-brand__name">
              PILLAR<b>PAYOUT</b>
            </span>
          </Link>
          <nav className="pp-footer__links" aria-label="Liens de pied de page">
            {LINKS.map((l) => (
              <Link key={l.href} href={l.href}>
                {l.label}
              </Link>
            ))}
          </nav>
        </div>

        <div className="pp-footer__legal">
          <span>
            ÉQUITÉ PROUVABLE · <b>AVANTAGE VÉRIFIABLE</b> · CAMEROUN
          </span>
          <span>© {year} PillarPayout · 18+ · Jouez de manière responsable</span>
        </div>
      </div>
    </footer>
  );
}
