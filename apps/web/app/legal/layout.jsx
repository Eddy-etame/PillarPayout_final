// /legal — SEO shell (server component).
// Terms / privacy / responsible gaming — SEO shell.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/legal');

const graph = jsonLdGraph(webPageLd('/legal'), breadcrumbLd('/legal'));

export default function LegalLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
