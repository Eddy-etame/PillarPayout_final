'use client';
// AURUM Header — real logo mark (PNG, never SVG) + nav + live balance + auth state.
// Sticky, glass, gold-lit. Mobile: nav collapses into a burger sheet.
import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/hooks/useAuth';
import { formatFCFA } from '@/lib/format';
import Button from '@/components/ui/Button';

const NAV = [
  { href: '/play', label: 'Jouer' },
  { href: '/tournaments', label: 'Tournois' },
  { href: '/community', label: 'Communauté' },
  { href: '/fairness', label: 'Équité' },
  { href: '/wallet', label: 'Portefeuille' },
];

export default function Header() {
  const pathname = usePathname();
  const { user, profile, loading, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const isActive = (href) => pathname === href || (href !== '/' && pathname?.startsWith(href));

  return (
    <>
      <header className="pp-header">
        <div className="pp-header__inner">
          <Link href="/" className="pp-brand" aria-label="PillarPayout — accueil" onClick={() => setOpen(false)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="pp-brand__mark" src="/brand/icon-transparent-w96.png" alt="" width={30} height={30} />
            <span className="pp-brand__name">
              PILLAR<b>PAYOUT</b>
            </span>
          </Link>

          <nav className="pp-nav" aria-label="Navigation principale">
            {NAV.map((n) => (
              <Link key={n.href} href={n.href} className={`pp-nav__link ${isActive(n.href) ? 'is-active' : ''}`.trim()}>
                {n.label}
              </Link>
            ))}
          </nav>

          <div className="pp-grow" />

          {!loading && user && (
            <Link href="/profile" className="pp-header__balance" aria-label="Mon compte — solde">
              <b className="pp-mono">{formatFCFA(profile?.balance ?? 0)}</b>
              <small>SOLDE</small>
            </Link>
          )}

          {!loading &&
            (user ? (
              <Button variant="ghost" size="sm" onClick={signOut}>
                Sortir
              </Button>
            ) : (
              <Link href="/auth" className="pp-btn pp-btn--gold pp-btn--sm">
                Connexion
              </Link>
            ))}

          <button
            type="button"
            className="pp-burger"
            aria-label="Menu"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            <span />
          </button>
        </div>
      </header>

      <div className={`pp-mobile-nav ${open ? 'is-open' : ''}`.trim()}>
        {NAV.map((n) => (
          <Link
            key={n.href}
            href={n.href}
            className={isActive(n.href) ? 'is-active' : ''}
            onClick={() => setOpen(false)}
          >
            {n.label}
          </Link>
        ))}
      </div>
    </>
  );
}
