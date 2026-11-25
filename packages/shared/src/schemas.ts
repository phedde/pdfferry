import { z } from "zod";
import { FORMAT_META, SERVER_FORMATS, type ServerFormat } from "./formats";
import { DEFAULT_OPTIONS, ENGINE_PAPERS, FONT_SIZES, PAPER_PRESETS, type ConvertOptions } from "./options";

export const LOCALES = ["en", "ar"] as const;
export type Locale = (typeof LOCALES)[number];

export const jobQuerySchema = z
  .object({
    format: z.enum(SERVER_FORMATS),
    paper: z.enum(PAPER_PRESETS).optional(),
    font: z.enum(FONT_SIZES).optional(),
    locale: z.enum(LOCALES).default("en"),
  })
  .strict();

export type JobQuery = z.infer<typeof jobQuerySchema>;

/** Parse and normalize job query params. Returns null when invalid (caller responds 400 INVALID_OPTIONS). */
export function parseJobQuery(
  input: Record<string, string | undefined>,
): { format: ServerFormat; options: ConvertOptions; locale: Locale } | null {
  const r = jobQuerySchema.safeParse(input);
  if (!r.success) return null;
  const engine = FORMAT_META[r.data.format].engine;
  const defaults = DEFAULT_OPTIONS[engine];
  const paper = r.data.paper ?? defaults.paper;
  if (!ENGINE_PAPERS[engine].includes(paper)) return null;
  return {
    format: r.data.format,
    options: { paper, font: r.data.font ?? defaults.font },
    locale: r.data.locale,
  };
}

export const sessionRequestSchema = z.object({ turnstileToken: z.string().min(1).max(4096) });
