// /recu — SEO shell (server component).
// Le vérificateur public de reçus : indexable, c'est une surface de confiance
// (« est-ce qu'ils paient ? » est la requête de ce marché). Les reçus
// individuels, eux, sont en noindex — voir app/recu/[ref]/layout.jsx.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/recu');

const graph = jsonLdGraph(webPageLd('/recu'), breadcrumbLd('/recu'));

export default function ReceiptLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
