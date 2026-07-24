// JsonLd — renders a schema.org graph as an <script type="application/ld+json">
// data block. Server component (no 'use client'): the JSON ships inside the HTML
// so crawlers and AI answer engines read it without executing anything.
//
// `type="application/ld+json"` is a DATA BLOCK, not an executable script, so the
// per-request nonce CSP set in middleware.js does not apply to it.
//
//   <JsonLd data={jsonLdGraph(organizationLd(), websiteLd())} />

/** Escape the sequences that could terminate the <script> element early. */
function serialize(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export default function JsonLd({ data, id }) {
  if (!data) return null;
  return (
    <script type="application/ld+json" {...(id ? { id } : {})} dangerouslySetInnerHTML={{ __html: serialize(data) }} />
  );
}
