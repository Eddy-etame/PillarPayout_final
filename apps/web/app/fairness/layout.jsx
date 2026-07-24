// /fairness — SEO shell (server component).
// Provably-fair explainer + in-browser verifier — the highest-value
// organic page we own. SEO shell for the client screen.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/fairness');

const graph = jsonLdGraph(webPageLd('/fairness'), breadcrumbLd('/fairness'));

export default function FairnessLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
