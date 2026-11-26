/**
 * Read the EXIF orientation (1..8) from JPEG bytes. Returns 1 when absent or unreadable.
 * Phone cameras save portrait photos as landscape pixels plus an orientation tag,
 * so a JPEG embedded as-is in a PDF would appear sideways without this.
 */
export function jpegOrientation(bytes: Uint8Array): number {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return 1;
  let off = 2;
  while (off + 4 <= v.byteLength) {
    const marker = v.getUint16(off);
    const len = v.getUint16(off + 2);
    if (marker === 0xffe1 && off + 10 <= v.byteLength && v.getUint32(off + 4) === 0x45786966) {
      const tiff = off + 10;
      if (tiff + 8 > v.byteLength) return 1;
      const little = v.getUint16(tiff) === 0x4949;
      const ifd = tiff + v.getUint32(tiff + 4, little);
      if (ifd + 2 > v.byteLength) return 1;
      const count = v.getUint16(ifd, little);
      for (let i = 0; i < count; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 10 > v.byteLength) return 1;
        if (v.getUint16(e, little) === 0x0112) {
          const o = v.getUint16(e + 8, little);
          return o >= 1 && o <= 8 ? o : 1;
        }
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return 1; // start of scan: no EXIF before image data
    off += 2 + len;
  }
  return 1;
}

/** Clockwise rotation implied by an EXIF orientation, or null for mirrored orientations (2, 4, 5, 7). */
export function orientationRotation(o: number): 0 | 90 | 180 | 270 | null {
  return ({ 1: 0, 3: 180, 6: 90, 8: 270 } as const)[o as 1 | 3 | 6 | 8] ?? null;
}
