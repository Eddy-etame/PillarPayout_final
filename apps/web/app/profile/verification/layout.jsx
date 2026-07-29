// /profile/verification — SEO shell (server component).
// Private player area, and one that carries identity data: metadata marks it
// noindex,nofollow exactly like /profile and /profile/ambassador.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/profile/verification');

const graph = jsonLdGraph(webPageLd('/profile/verification'), breadcrumbLd('/profile/verification'));

export default function VerificationLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
