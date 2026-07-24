// /community — SEO shell (server component).
// Community goals — SEO shell.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/community');

const graph = jsonLdGraph(webPageLd('/community'), breadcrumbLd('/community'));

export default function CommunityLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
