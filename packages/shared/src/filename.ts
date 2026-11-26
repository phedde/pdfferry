import { FORMAT_META, SERVER_FORMATS } from "./formats";

const ALL_EXTENSIONS = SERVER_FORMATS.flatMap((f) => FORMAT_META[f].extensions).sort((a, b) => b.length - a.length);

/**
 * Turn the client's original file name into a safe download name ending in ".pdf".
 * Strips paths, control characters and characters that break headers or file systems.
 */
export function toDownloadName(raw: string | null | undefined): string {
  let name = "";
  try {
    name = decodeURIComponent(raw ?? "");
  } catch {
    name = raw ?? "";
  }
  name = name.split(/[\\/]/).pop() ?? "";
  const lower = name.toLowerCase();
  const ext = ALL_EXTENSIONS.find((e) => lower.endsWith(e));
  if (ext) name = name.slice(0, -ext.length);
  name = name
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f"*:<>?|\\/]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "");
  // Keep it reasonably short, by code points so a surrogate pair is never split.
  name = Array.from(name).slice(0, 120).join("").trim();
  return (name || "document") + ".pdf";
}

/** ASCII-only fallback for the plain `filename=` parameter of Content-Disposition. */
export function asciiFallbackName(downloadName: string): string {
  const ascii = downloadName.replace(/[^\x20-\x7e]/g, "").replace(/["%;\\]/g, "").trim();
  return ascii.length > 4 && ascii !== ".pdf" ? ascii : "file.pdf";
}
