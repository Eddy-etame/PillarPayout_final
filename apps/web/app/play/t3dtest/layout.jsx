// /play/t3dtest — SEO shell (server component).
// Internal Tower3D visual harness — noindex,nofollow.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/play/t3dtest');

const graph = jsonLdGraph(webPageLd('/play/t3dtest'), breadcrumbLd('/play/t3dtest'));

export default function T3DTestLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
