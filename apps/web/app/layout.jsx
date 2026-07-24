import './globals.css';
import { Space_Grotesk, IBM_Plex_Mono } from 'next/font/google';
import Providers from '@/components/Providers';
import SiteChrome from '@/components/layout/SiteChrome';
import RegisterSW from '@/components/RegisterSW';
import InstallPrompt from '@/components/InstallPrompt';
import JsonLd from '@/components/JsonLd';
import {
  SITE_URL,
  SITE_NAME,
  buildMetadata,
  jsonLdGraph,
  organizationLd,
  websiteLd,
  gameLd,
  webPageLd,
} from '@/lib/seo';

// Self-hosted via next/font (no external @import). Exposed as CSS vars consumed
// by globals.css: --font-display (UI) and --font-mono (numbers/seeds/hashes).
const display = Space_Grotesk({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-display',
  display: 'swap',
});

const mono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-mono',
  display: 'swap',
});

// ---------------------------------------------------------------------------
// Metadata.
// The root entry doubles as the HOME page's metadata (app/page.jsx is a client
// component and cannot export it) and as the default every child layout
// inherits. Per-route overrides live in app/<route>/layout.jsx — see lib/seo.js.
// ---------------------------------------------------------------------------
const home = buildMetadata('/');

export const metadata = {
  metadataBase: new URL(SITE_URL),
  applicationName: SITE_NAME,
  ...home,
  // Child routes render as "Page · PillarPayout"; home keeps its absolute title.
  title: {
    default: `${SITE_NAME} — Vérifiez. Jouez. Encaissez.`,
    template: `%s · ${SITE_NAME}`,
  },
  authors: [{ name: SITE_NAME, url: SITE_URL }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  category: 'games',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    title: SITE_NAME,
    statusBarStyle: 'black-translucent',
  },
  icons: {
    icon: [
      { url: '/favicon.ico', sizes: '48x48' },
      { url: '/icons/favicon-32.png', type: 'image/png', sizes: '32x32' },
      { url: '/icons/favicon-16.png', type: 'image/png', sizes: '16x16' },
      { url: '/icons/icon-192.png', type: 'image/png', sizes: '192x192' },
      { url: '/icons/icon-512.png', type: 'image/png', sizes: '512x512' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
    shortcut: ['/favicon.ico'],
  },
  formatDetection: { telephone: false, address: false, email: false },
  referrer: 'strict-origin-when-cross-origin',
  other: {
    // `apple-mobile-web-app-capable` is deprecated; Chrome logs a warning unless
    // the standard `mobile-web-app-capable` is ALSO present. Next emits the
    // Apple one from appleWebApp above, so we add the standard twin here.
    'mobile-web-app-capable': 'yes',
    'apple-mobile-web-app-title': SITE_NAME,
  },
};

export const viewport = {
  themeColor: '#08090D',
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

// One @graph for the whole site: Organization + WebSite (with SearchAction) +
// the Game entity + the home WebPage node, cross-referenced by @id.
const siteGraph = jsonLdGraph(organizationLd(), websiteLd(), gameLd(), webPageLd('/'));

export default function RootLayout({ children }) {
  return (
    <html lang="fr-CM" className={`${display.variable} ${mono.variable}`}>
      <head>
        <JsonLd id="ld-site" data={siteGraph} />
      </head>
      <body>
        <Providers>
          <SiteChrome>{children}</SiteChrome>
        </Providers>
        {/* PWA: service-worker registration + installable prompt, global on every route. */}
        <RegisterSW />
        <InstallPrompt />
      </body>
    </html>
  );
}
