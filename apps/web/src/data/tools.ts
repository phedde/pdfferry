import type { ServerFormat } from "@pdfferry/shared/formats";
import type { Locale } from "../i18n";

export interface ToolLink {
  slug: string;
  /** Short label used in nav, footer and related links. */
  label: string;
  /** One-line description for the home page cards. */
  blurb: string;
  format?: ServerFormat;
}

/** EN converter pages, in nav order. */
export const EN_TOOLS: ToolLink[] = [
  { slug: "epub-to-pdf", label: "EPUB to PDF", format: "epub", blurb: "Apple Books, Kobo and most library ebooks." },
  { slug: "mobi-to-pdf", label: "MOBI to PDF", format: "mobi", blurb: "Older Kindle and Mobipocket ebooks." },
  { slug: "azw3-to-pdf", label: "AZW3 to PDF", format: "azw3", blurb: "Kindle Format 8 ebooks without DRM." },
  { slug: "fb2-to-pdf", label: "FB2 to PDF", format: "fb2", blurb: "FictionBook files, including .fb2.zip." },
  { slug: "cbz-to-pdf", label: "CBZ to PDF", format: "cbz", blurb: "ZIP comic archives, at full image quality." },
  { slug: "cbr-to-pdf", label: "CBR to PDF", format: "cbr", blurb: "RAR comic archives, pages kept in order." },
  { slug: "djvu-to-pdf", label: "DjVu to PDF", format: "djvu", blurb: "Scanned books and documents." },
  { slug: "image-to-pdf", label: "Image to PDF", blurb: "JPG, PNG and HEIC photos, made in your browser." },
];

/** AR pages (plan 9.1). Draft copy: needs native review. */
export const AR_TOOLS: ToolLink[] = [
  { slug: "image-to-pdf", label: "تحويل الصور إلى PDF", blurb: "صور JPG وPNG وHEIC، داخل متصفحك دون رفع." },
  { slug: "epub-to-pdf", label: "تحويل EPUB إلى PDF", format: "epub", blurb: "كتب EPUB الإلكترونية بحجم الصفحة الذي تختاره." },
];

export const toolsFor = (locale: Locale) => (locale === "ar" ? AR_TOOLS : EN_TOOLS);

/** Slugs ("" = home) that exist in BOTH locales. Only these get hreflang alternates. */
export const BILINGUAL = new Set(["", "image-to-pdf", "epub-to-pdf", "privacy", "terms"]);

/** Split a pathname like "/ar/epub-to-pdf" into locale and slug. */
export function parsePath(pathname: string): { locale: Locale; slug: string } {
  const clean = pathname.replace(/\.html$/, "").replace(/(^|\/)index$/, "").replace(/\/$/, "");
  if (clean === "/ar" || clean.startsWith("/ar/")) return { locale: "ar", slug: clean.slice(4) };
  return { locale: "en", slug: clean.replace(/^\//, "") };
}
