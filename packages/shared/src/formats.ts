export const SERVER_FORMATS = ["epub", "mobi", "azw3", "fb2", "cbz", "cbr", "djvu"] as const;
export type ServerFormat = (typeof SERVER_FORMATS)[number];
export type Engine = "calibre" | "comic" | "djvu";

export const FORMAT_META: Record<
  ServerFormat,
  { extensions: string[]; engine: Engine; supportsPaperOptions: boolean }
> = {
  epub: { extensions: [".epub"], engine: "calibre", supportsPaperOptions: true },
  mobi: { extensions: [".mobi", ".prc"], engine: "calibre", supportsPaperOptions: true },
  azw3: { extensions: [".azw3"], engine: "calibre", supportsPaperOptions: true },
  fb2: { extensions: [".fb2", ".fb2.zip"], engine: "calibre", supportsPaperOptions: true },
  cbz: { extensions: [".cbz"], engine: "comic", supportsPaperOptions: true },
  cbr: { extensions: [".cbr"], engine: "comic", supportsPaperOptions: true },
  djvu: { extensions: [".djvu", ".djv"], engine: "djvu", supportsPaperOptions: false },
};

export function isServerFormat(v: unknown): v is ServerFormat {
  return typeof v === "string" && (SERVER_FORMATS as readonly string[]).includes(v);
}

/** Detect a server format from a filename by extension. Longest extension wins (".fb2.zip" before ".zip"). */
export function formatFromFilename(name: string): ServerFormat | null {
  const lower = name.toLowerCase();
  let best: { f: ServerFormat; len: number } | null = null;
  for (const f of SERVER_FORMATS) {
    for (const ext of FORMAT_META[f].extensions) {
      if (lower.endsWith(ext) && (!best || ext.length > best.len)) best = { f, len: ext.length };
    }
  }
  return best?.f ?? null;
}
