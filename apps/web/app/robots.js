// app/robots.js — Next 14 generates /robots.txt from this.
//
// Policy:
//   * Everything public is crawlable, including /og (social crawlers must be
//     able to fetch the card) and the static assets under /brand and /icons.
//   * Private + operational surfaces are disallowed: the API, the admin console,
//     the player's own profile, the internal 3D harness and Next's build output.
//   * The disallow list is derived from ROUTES (index:false) so it cannot drift.
//
// robots.txt is a crawl instruction, NOT an access control. The real gates are
// middleware.js + the Supabase RLS policies.
import { ROUTES, SITE_URL, abs } from '@/lib/seo';

const PRIVATE_ROUTES = Object.entries(ROUTES)
  .filter(([, r]) => !r.index)
  .map(([path]) => path);

export default function robots() {
  const disallow = ['/api/', '/_next/', ...PRIVATE_ROUTES.map((p) => `${p}/`), ...PRIVATE_ROUTES];

  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/og'],
        disallow,
      },
      // AI answer engines: allowed, same policy. Being cited by them is the
      // whole point of the JSON-LD entity graph.
      {
        userAgent: ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'PerplexityBot', 'ClaudeBot', 'Claude-Web', 'Google-Extended'],
        allow: '/',
        disallow,
      },
      // Aggressive commercial SEO crawlers add load and give us nothing.
      {
        userAgent: ['AhrefsBot', 'SemrushBot', 'MJ12bot', 'DotBot', 'PetalBot'],
        disallow: '/',
      },
    ],
    sitemap: abs('/sitemap.xml'),
    host: SITE_URL,
  };
}
