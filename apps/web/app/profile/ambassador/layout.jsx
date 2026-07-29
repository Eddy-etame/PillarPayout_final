// /profile/ambassador — SEO shell (server component).
// Private player area — metadata marks it noindex,nofollow, exactly like /profile.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/profile/ambassador');

const graph = jsonLdGraph(webPageLd('/profile/ambassador'), breadcrumbLd('/profile/ambassador'));

export default function AmbassadorLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
