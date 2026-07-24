// /tournaments — SEO shell (server component).
// Tournaments + leaderboard — SEO shell.
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd } from '@/lib/seo';

export const metadata = buildMetadata('/tournaments');

const graph = jsonLdGraph(webPageLd('/tournaments'), breadcrumbLd('/tournaments'));

export default function TournamentsLayout({ children }) {
  return (
    <>
      <JsonLd data={graph} />
      {children}
    </>
  );
}
