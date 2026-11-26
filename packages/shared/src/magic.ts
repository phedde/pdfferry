import type { ServerFormat } from "./formats";

/** Bytes needed for magicMatches. */
export const MAGIC_PEEK_BYTES = 4096;

/**
 * Lightweight magic-byte check on the first bytes of an upload (Worker side).
 * The container re-validates in full (EPUB mimetype entry, CBZ image entries, DRM, ...).
 */
export function magicMatches(format: ServerFormat, head: Uint8Array): boolean {
  const ascii = (start: number, end: number) => String.fromCharCode(...head.subarray(start, end));
  const isZip = head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  switch (format) {
    case "epub":
    case "cbz":
      return isZip;
    case "fb2": {
      if (isZip) return true; // .fb2.zip
      let text = new TextDecoder().decode(head.subarray(0, MAGIC_PEEK_BYTES));
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
      return text.trimStart().startsWith("<?xml") && text.includes("<FictionBook");
    }
    case "mobi":
    case "azw3":
      return head.length >= 68 && ascii(60, 68) === "BOOKMOBI";
    case "cbr":
      return head.length >= 6 && ascii(0, 6) === "Rar!\x1a\x07";
    case "djvu":
      return head.length >= 8 && ascii(0, 8) === "AT&TFORM";
  }
}
