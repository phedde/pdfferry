// DRM detection. We only DETECT and REJECT protected files. Never add code that removes protection.
import { open } from "node:fs/promises";
import { listZip, readZipEntry } from "./zip.js";

// Font obfuscation is not DRM: IDPF and Adobe font mangling only scramble embedded fonts.
const FONT_OBFUSCATION = new Set(["http://www.idpf.org/2008/embedding", "http://ns.adobe.com/pdf/enc#RC"]);

export async function epubHasDrm(path, zip) {
  zip ??= await listZip(path);
  if (!zip) return false;
  const names = new Set(zip.entries.map((e) => e.name));
  if (names.has("META-INF/rights.xml")) return true; // Adobe ADEPT
  if (names.has("META-INF/license.lcpl")) return true; // Readium LCP
  if (names.has("META-INF/sinf.xml")) return true; // Apple FairPlay
  const enc = zip.entries.find((e) => e.name === "META-INF/encryption.xml");
  if (!enc) return false;
  const xml = await readZipEntry(path, enc, 4 * 1024 * 1024);
  if (!xml) return true; // unreadable or huge encryption.xml: treat as protected
  const algos = [...xml.toString("utf8").matchAll(/EncryptionMethod[^>]*Algorithm\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]);
  return algos.some((a) => !FONT_OBFUSCATION.has(a));
}

/** PalmDOC header encryption field: record 0, offset 12, uint16 BE. */
export async function mobiHasDrm(path) {
  const fh = await open(path, "r");
  try {
    const h = Buffer.alloc(86);
    const { bytesRead } = await fh.read(h, 0, 86, 0);
    if (bytesRead < 86) return false;
    const rec0 = h.readUInt32BE(78);
    const r = Buffer.alloc(16);
    const { bytesRead: n } = await fh.read(r, 0, 16, rec0);
    if (n < 14) return false;
    return r.readUInt16BE(12) !== 0;
  } finally {
    await fh.close();
  }
}

export async function hasDrm(path, format, zip) {
  if (format === "epub") return epubHasDrm(path, zip);
  if (format === "mobi" || format === "azw3") return mobiHasDrm(path);
  return false;
}
