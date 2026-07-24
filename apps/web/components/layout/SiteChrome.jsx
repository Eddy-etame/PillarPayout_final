'use client';
// Shared shell: renders Header + Footer around page content, EXCEPT on immersive
// full-screen routes (the /play dashboard) which own their entire viewport chrome.
import { usePathname } from 'next/navigation';
import Header from './Header';
import Footer from './Footer';

// Routes that render their own full-bleed chrome (no global header/footer).
const BARE_PREFIXES = ['/play'];

export default function SiteChrome({ children }) {
  const pathname = usePathname() || '/';
  const bare = BARE_PREFIXES.some((p) => pathname === p || pathname.startsWith(p + '/'));

  if (bare) return children;

  return (
    <div className="pp-shell">
      <Header />
      <div className="pp-shell__main">{children}</div>
      <Footer />
    </div>
  );
}
