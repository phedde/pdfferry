import type { Engine } from "./formats";

export const PAPER_PRESETS = ["a4", "letter", "a5", "ereader6", "ereader7", "fit"] as const;
export type PaperPreset = (typeof PAPER_PRESETS)[number]; // "fit" = comics only, page = image size
export const FONT_SIZES = ["s", "m", "l"] as const;
export type FontSize = (typeof FONT_SIZES)[number]; // calibre engine only

export interface ConvertOptions {
  paper: PaperPreset;
  font: FontSize;
}

export const DEFAULT_OPTIONS = {
  calibre: { paper: "a4", font: "m" },
  comic: { paper: "fit", font: "m" },
  djvu: { paper: "a4", font: "m" }, // ignored by engine
} as const satisfies Record<Engine, ConvertOptions>;

/** Paper presets each engine accepts. */
export const ENGINE_PAPERS: Record<Engine, readonly PaperPreset[]> = {
  calibre: ["a4", "letter", "a5", "ereader6", "ereader7"],
  comic: ["fit", "a4", "letter", "a5"],
  djvu: ["a4"],
};
