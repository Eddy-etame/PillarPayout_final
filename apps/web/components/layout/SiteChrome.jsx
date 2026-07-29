'use client';
// Shared shell: renders Header + Footer around page content, EXCEPT on immersive
// full-screen routes (the /play dashboard) which own their entire viewport chrome.
import { usePathname } from 'next/navigation';
import Header from './Header';
import Footer from './Footer';

// Routes that render their own full-bleed chrome (no global header/footer).
const BARE_PREFIXES = ['/play'];

// Routes that are DOCUMENTS, not pages. Two reasons the global header must not
// appear on a receipt:
//   1. THE HEADER SHOWS THE PLAYER'S BALANCE. A receipt exists to be
//      screenshotted and sent to a WhatsApp group; a screenshot that carries
//      "12 000 FCFA" in the top-right defeats the entire point of a document
//      that deliberately omits every amount — and paints a target on the player.
//   2. A clean frame screenshots better: no burger, no nav, just the document.
// Only the individual receipt is bare — /recu itself (the public verifier) keeps
// the full site chrome, because a visitor who lands there must be able to reach
// the rest of the product.
const BARE_PATTERNS = [/^\/recu\/[^/]+\/?$/];

export default function SiteChrome({ children }) {
  const pathname = usePathname() || '/';
  const bare =
    BARE_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/')) ||
    BARE_PATTERNS.some((re) => re.test(pathname));

  if (bare) return children;

  return (
    <div className="pp-shell">
      <Header />
      <div className="pp-shell__main">{children}</div>
      <Footer />
    </div>
  );
}
