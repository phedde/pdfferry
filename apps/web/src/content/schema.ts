import type { ServerFormat } from "@pdfferry/shared/formats";

/** One converter page per locale: src/content/converters/<locale>/<slug>.json (plan 9.2). */
export interface ConverterContent {
  slug: string;
  locale: "en" | "ar";
  format: ServerFormat | "image";
  title: string;
  metaDescription: string;
  h1: string;
  intro: string;
  steps: string[];
  /** body: paragraphs separated by blank lines; lines starting with "- " become a list. */
  sections: { h2: string; body: string }[];
  faqs: { q: string; a: string }[];
  related: string[];
  needsNativeReview: boolean;
}

const files = import.meta.glob<ConverterContent>("./converters/*/*.json", { eager: true, import: "default" });

export function convertersFor(locale: "en" | "ar"): ConverterContent[] {
  return Object.values(files).filter((c) => c.locale === locale);
}

export function converter(locale: "en" | "ar", slug: string) {
  return convertersFor(locale).find((c) => c.slug === slug);
}

/** Split a body string into blocks: paragraphs and bullet lists. */
export function blocks(body: string): ({ type: "p"; text: string } | { type: "ul"; items: string[] })[] {
  return body
    .split(/\n\s*\n/)
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const lines = chunk.split("\n").map((l) => l.trim());
      return lines.every((l) => l.startsWith("- "))
        ? { type: "ul" as const, items: lines.map((l) => l.slice(2)) }
        : { type: "p" as const, text: lines.join(" ") };
    });
}
