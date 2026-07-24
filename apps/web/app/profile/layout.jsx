// /profile — SEO shell (server component).
// Private player area — metadata marks it noindex,nofollow.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/profile');

const graph = jsonLdGraph(webPageLd('/profile'), breadcrumbLd('/profile'));

export default function ProfileLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
