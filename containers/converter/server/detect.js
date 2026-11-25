// Magic-byte validation: the uploaded bytes must match the claimed format.
import { open } from "node:fs/promises";
import { listZip, firstLocalEntry } from "./zip.js";

const IMAGE_RE = /\.(jpe?g|png|webp|gif)$/i;

async function head(path, n) {
  const fh = await open(path, "r");
  try {
    const b = Buffer.alloc(n);
    const { bytesRead } = await fh.read(b, 0, n, 0);
    return b.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

const isZip = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/**
 * Returns { ok: true, zip? } or { ok: false }.
 * `zip` (the listing) is returned for zip-based formats so later steps can reuse it.
 */
export async function detect(path, format) {
  const b = await head(path, 4096);
  switch (format) {
    case "epub": {
      if (!isZip(b)) return { ok: false };
      const first = await firstLocalEntry(path);
      if (first?.name === "mimetype" && first.content.startsWith("application/epub+zip")) return { ok: true };
      // Lenient fallback: some real-world EPUBs compress or misplace the mimetype entry.
      const zip = await listZip(path);
      const ok = !!zip?.entries.some((e) => e.name === "META-INF/container.xml");
      return { ok, zip };
    }
    case "cbz": {
      if (!isZip(b)) return { ok: false };
      const zip = await listZip(path);
      return { ok: !!zip?.entries.some((e) => IMAGE_RE.test(e.name)), zip };
    }
    case "fb2": {
      if (isZip(b)) {
        const zip = await listZip(path);
        const entry = zip?.entries.find((e) => /\.fb2$/i.test(e.name) && !e.name.startsWith("__MACOSX/"));
        return { ok: !!entry, zip, fb2Entry: entry };
      }
      let text = b.toString("utf8");
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return { ok: text.trimStart().startsWith("<?xml") && text.includes("<FictionBook") };
    }
    case "mobi":
    case "azw3":
      return { ok: b.length >= 68 && b.toString("latin1", 60, 68) === "BOOKMOBI" };
    case "cbr":
      return { ok: b.length >= 6 && b.toString("latin1", 0, 6) === "Rar!\x1a\x07" };
    case "djvu":
      return { ok: b.length >= 8 && b.toString("latin1", 0, 8) === "AT&TFORM" };
    default:
      return { ok: false };
  }
}
