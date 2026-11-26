import type { ConverterContent } from "../content/schema";

export function softwareApp(c: ConverterContent, url: string) {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: c.h1,
    url,
    description: c.metaDescription,
    applicationCategory: "UtilitiesApplication",
    operatingSystem: "Web",
    inLanguage: c.locale,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  };
}

export function faqPage(faqs: { q: string; a: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
  };
}

export function breadcrumbs(items: { name: string; url: string }[]) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: items.map((it, i) => ({ "@type": "ListItem", position: i + 1, name: it.name, item: it.url })),
  };
}
