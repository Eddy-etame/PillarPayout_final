// /play — SEO shell (server component).
// The live table. Metadata + breadcrumb live here because app/play/page.jsx
// is a client component and cannot export metadata itself.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/play');

const graph = jsonLdGraph(webPageLd('/play'), breadcrumbLd('/play'));

export default function PlayLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
