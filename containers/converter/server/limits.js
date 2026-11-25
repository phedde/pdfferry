// Runtime limits. Env vars let the Worker (or a test) override the defaults.
const num = (v, d) => (v && Number.isFinite(Number(v)) ? Number(v) : d);

export const PORT = num(process.env.PORT, 8080);
export const MAX_INPUT_BYTES = num(process.env.MAX_INPUT_MB, 100) * 1024 * 1024;
export const CONVERT_TIMEOUT_MS = num(process.env.CONVERT_TIMEOUT_S, 150) * 1000;
export const JOBS_DIR = process.env.JOBS_DIR || "/tmp/jobs";
export const MIN_PDF_BYTES = 1024;

// Comic zip-bomb guard (also enforced in scripts/comic2pdf.py).
export const COMIC_MAX_ENTRIES = 2000;
export const COMIC_MAX_ENTRY_BYTES = 100 * 1024 * 1024;
export const COMIC_MAX_TOTAL_BYTES = 1.5 * 1024 * 1024 * 1024;

export const SERVER_FORMATS = ["epub", "mobi", "azw3", "fb2", "cbz", "cbr", "djvu"];
export const PAPERS = {
  calibre: ["a4", "letter", "a5", "ereader6", "ereader7"],
  comic: ["fit", "a4", "letter", "a5"],
  djvu: ["a4"],
};
export const ENGINE = { epub: "calibre", mobi: "calibre", azw3: "calibre", fb2: "calibre", cbz: "comic", cbr: "comic", djvu: "djvu" };
export const FONTS = ["s", "m", "l"];
