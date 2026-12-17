// /play/t3dtest — internal Tower3D visual harness (drives the scene to any exact
// state via the query string, for screenshot QA).
//
// DEV ONLY. It used to ship to production as a public route. A production build
// now answers it with the site's 404; locally (`npm run dev`) it still works.
import { notFound } from 'next/navigation';
import { buildMetadata } from '@/lib/seo';

export const metadata = buildMetadata('/play/t3dtest');

export default function T3DTestLayout({ children }) {
  if (process.env.NODE_ENV === 'production') notFound();
  return children;
}
