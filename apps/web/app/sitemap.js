// app/sitemap.js — Next 14 generates /sitemap.xml from this.
//
// Driven by the ROUTES table in lib/seo.js so a route can never be added to the
// app and silently forgotten here. Only entries with `index: true` are listed
// (a sitemap must never advertise a noindex URL), and each one carries its
// hreflang alternates so Google sees the market mapping from the sitemap too.
import { ROUTES, SITE_URL, abs, alternateLanguages } from '@/lib/seo';

export default function sitemap() {
  const lastModified = new Date();

  return Object.entries(ROUTES)
    .filter(([, r]) => r.index)
    .map(([path, r]) => ({
      url: path === '/' ? SITE_URL : abs(path),
      lastModified,
      changeFrequency: r.changeFrequency || 'monthly',
      priority: r.priority ?? 0.5,
      alternates: { languages: alternateLanguages(path) },
    }));
}
