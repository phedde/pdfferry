// Minimal ZIP reader: central directory listing + single-entry extraction.
// Enough for format detection and DRM checks without unpacking the whole archive.
import { open } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";

const EOCD_SIG = 0x06054b50;
const Z64_LOCATOR_SIG = 0x07064b50;
const Z64_EOCD_SIG = 0x06064b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;

export async function listZip(path) {
  const fh = await open(path, "r");
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 65557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
    if (eocd < 0) return null;
    let count = tail.readUInt16LE(eocd + 10);
    let cdSize = tail.readUInt32LE(eocd + 12);
    let cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const loc = eocd - 20;
      if (loc < 0 || tail.readUInt32LE(loc) !== Z64_LOCATOR_SIG) return null;
      const z64Off = Number(tail.readBigUInt64LE(loc + 8));
      const z = Buffer.alloc(56);
      await fh.read(z, 0, 56, z64Off);
      if (z.readUInt32LE(0) !== Z64_EOCD_SIG) return null;
      count = Number(z.readBigUInt64LE(32));
      cdSize = Number(z.readBigUInt64LE(40));
      cdOffset = Number(z.readBigUInt64LE(48));
    }
    if (cdOffset + cdSize > size || cdSize > 64 * 1024 * 1024) return null;
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const entries = [];
    let p = 0;
    while (p + 46 <= cd.length && cd.readUInt32LE(p) === CEN_SIG) {
      const method = cd.readUInt16LE(p + 10);
      let compSize = cd.readUInt32LE(p + 20);
      let size_ = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let localOffset = cd.readUInt32LE(p + 42);
      const name = cd.toString("utf8", p + 46, p + 46 + nameLen);
      // zip64 extra field
      let e = p + 46 + nameLen;
      const eEnd = e + extraLen;
      while (e + 4 <= eEnd) {
        const id = cd.readUInt16LE(e), len = cd.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let q = e + 4;
          if (size_ === 0xffffffff) { size_ = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (compSize === 0xffffffff) { compSize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(cd.readBigUInt64LE(q)); }
        }
        e += 4 + len;
      }
      entries.push({ name, method, compSize, size: size_, localOffset });
      p += 46 + nameLen + extraLen + commentLen;
    }
    return { entries, count };
  } finally {
    await fh.close();
  }
}

/** Read one entry's bytes. Refuses entries larger than maxBytes (uncompressed). */
export async function readZipEntry(path, entry, maxBytes = 4 * 1024 * 1024) {
  if (entry.size > maxBytes || entry.compSize > maxBytes) return null;
  const fh = await open(path, "r");
  try {
    const h = Buffer.alloc(30);
    await fh.read(h, 0, 30, entry.localOffset);
    if (h.readUInt32LE(0) !== LOC_SIG) return null;
    const start = entry.localOffset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
    const data = Buffer.alloc(entry.compSize);
    await fh.read(data, 0, entry.compSize, start);
    if (entry.method === 0) return data;
    if (entry.method === 8) return inflateRawSync(data, { maxOutputLength: maxBytes });
    return null;
  } finally {
    await fh.close();
  }
}

/** First local header name + stored content prefix (for the EPUB mimetype check). */
export async function firstLocalEntry(path) {
  const fh = await open(path, "r");
  try {
    const h = Buffer.alloc(30 + 256 + 64);
    const { bytesRead } = await fh.read(h, 0, h.length, 0);
    if (bytesRead < 30 || h.readUInt32LE(0) !== LOC_SIG) return null;
    const method = h.readUInt16LE(8);
    const nameLen = h.readUInt16LE(26), extraLen = h.readUInt16LE(28);
    const name = h.toString("utf8", 30, 30 + Math.min(nameLen, 256));
    const start = 30 + nameLen + extraLen;
    const content = method === 0 && start < bytesRead ? h.toString("latin1", start, Math.min(bytesRead, start + 64)) : "";
    return { name, method, content };
  } finally {
    await fh.close();
  }
}
