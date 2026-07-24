// /wallet — SEO shell (server component).
// Deposit / withdrawal screen (client component) — SEO shell.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/wallet');

const graph = jsonLdGraph(webPageLd('/wallet'), breadcrumbLd('/wallet'));

export default function WalletLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
