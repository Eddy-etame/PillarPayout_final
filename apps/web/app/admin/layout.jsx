// /admin — SEO shell (server component).
// Internal console — noindex,nofollow, never in the sitemap.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/admin');

const graph = jsonLdGraph(webPageLd('/admin'), breadcrumbLd('/admin'));

export default function AdminLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
