import type { ServerFormat } from "@pdfferry/shared/formats";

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

export const toolBySlug = (slug: string) => EN_TOOLS.find((t) => t.slug === slug);
