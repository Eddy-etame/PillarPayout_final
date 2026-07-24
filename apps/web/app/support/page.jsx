// Support & FAQ route. Server component holds SEO metadata + the FAQPage
// structured data; the interactive help centre (tabs + accordion + contact
// form) lives in the client child.
//
// The FAQPage markup is generated from faq-text.js, a plain-text mirror of the
// same questions the visitor sees — Google requires parity between the marked-up
// Q&A and the visible page.
import SupportClient from './SupportClient';
import JsonLd from '@/components/JsonLd';
import { buildMetadata, jsonLdGraph, webPageLd, breadcrumbLd, faqLd } from '@/lib/seo';
import { FAQ_TEXT } from './faq-text';

export const metadata = buildMetadata('/support');

const graph = jsonLdGraph(webPageLd('/support'), breadcrumbLd('/support'), faqLd('/support', FAQ_TEXT));

export default function SupportPage() {
  return (
    <>
      <JsonLd data={graph} />
      <SupportClient />
    </>
  );
}
