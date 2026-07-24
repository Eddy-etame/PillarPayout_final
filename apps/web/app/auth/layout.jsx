// /auth — SEO shell (server component).
// Sign-in / sign-up landing (referral links land here) — SEO shell.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/auth');

const graph = jsonLdGraph(webPageLd('/auth'), breadcrumbLd('/auth'));

export default function AuthLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
