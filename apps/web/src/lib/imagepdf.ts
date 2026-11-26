// Builds a PDF from images entirely in the browser. Loaded lazily (pdf-lib) on first "Create PDF".
import { degrees, PDFDocument, type PDFImage } from "pdf-lib";
import { jpegOrientation, orientationRotation } from "./exif";

export type PageSize = "fit" | "a4" | "letter";
export type Orientation = "auto" | "portrait" | "landscape";
export type Margin = "none" | "small" | "normal";
export type Rotation = 0 | 90 | 180 | 270;

export interface PdfImageInput {
  /** Original file, or the decoded JPEG for HEIC. */
  blob: Blob;
  kind: "jpeg" | "png" | "webp" | "heic";
  /** Extra clockwise rotation chosen by the user. */
  rotation: Rotation;
}

const PAGE_PT: Record<Exclude<PageSize, "fit">, [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};
const MARGIN_PT: Record<Margin, number> = { none: 0, small: 18, normal: 36 };
const PX_TO_PT = 0.75; // CSS pixel at 96 dpi
const JPEG_QUALITY = 0.92;

async function canvasJpeg(blob: Blob): Promise<Uint8Array> {
  // createImageBitmap applies EXIF orientation ("from-image") so the result is upright.
  const bmp = await createImageBitmap(blob, { imageOrientation: "from-image" });
  const canvas = document.createElement("canvas");
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  const ctx = canvas.getContext("2d")!;
  // White background: JPEG has no transparency.
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const out = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("encode"))), "image/jpeg", JPEG_QUALITY));
  canvas.width = canvas.height = 0; // free memory early
  return new Uint8Array(await out.arrayBuffer());
}

/** Embed one image and work out the total clockwise rotation to apply on the page. */
async function embed(doc: PDFDocument, img: PdfImageInput): Promise<{ image: PDFImage; rotation: Rotation }> {
  if (img.kind === "jpeg") {
    const bytes = new Uint8Array(await img.blob.arrayBuffer());
    const exif = orientationRotation(jpegOrientation(bytes));
    if (exif !== null) {
      // Lossless: embed the original JPEG and rotate it on the page.
      return { image: await doc.embedJpg(bytes), rotation: ((exif + img.rotation) % 360) as Rotation };
    }
    // Mirrored EXIF orientations are rare: re-encode through a canvas.
    return { image: await doc.embedJpg(await canvasJpeg(img.blob)), rotation: img.rotation };
  }
  if (img.kind === "png") {
    return { image: await doc.embedPng(new Uint8Array(await img.blob.arrayBuffer())), rotation: img.rotation };
  }
  // WEBP via canvas; HEIC arrives already decoded to JPEG.
  const bytes = img.kind === "heic" ? new Uint8Array(await img.blob.arrayBuffer()) : await canvasJpeg(img.blob);
  return { image: await doc.embedJpg(bytes), rotation: img.rotation };
}

export async function buildPdf(
  images: PdfImageInput[],
  opts: { pageSize: PageSize; orientation: Orientation; margin: Margin },
  onProgress: (done: number) => void,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setProducer("PDF Ferry");
  doc.setCreator("PDF Ferry");
  const m = MARGIN_PT[opts.margin];

  for (let i = 0; i < images.length; i++) {
    const { image, rotation } = await embed(doc, images[i]);
    const quarter = rotation === 90 || rotation === 270;
    // Size of the image as it will appear on the page (after rotation), in points.
    const natW = image.width * PX_TO_PT;
    const natH = image.height * PX_TO_PT;
    const shownW = quarter ? natH : natW;
    const shownH = quarter ? natW : natH;

    let pageW: number, pageH: number, scale: number;
    if (opts.pageSize === "fit") {
      pageW = shownW + 2 * m;
      pageH = shownH + 2 * m;
      scale = 1;
    } else {
      let [w, h] = PAGE_PT[opts.pageSize];
      const landscape = opts.orientation === "landscape" || (opts.orientation === "auto" && shownW > shownH);
      if (landscape) [w, h] = [h, w];
      pageW = w;
      pageH = h;
      scale = Math.min((w - 2 * m) / shownW, (h - 2 * m) / shownH);
    }

    const page = doc.addPage([pageW, pageH]);
    const drawW = natW * scale; // unrotated draw size
    const drawH = natH * scale;
    const boxW = quarter ? drawH : drawW;
    const boxH = quarter ? drawW : drawH;
    const left = (pageW - boxW) / 2;
    const bottom = (pageH - boxH) / 2;

    // pdf-lib rotates counter-clockwise around (x, y); place the anchor so the rotated
    // image fills exactly the centered box.
    const anchor: Record<Rotation, [number, number]> = {
      0: [left, bottom],
      90: [left, bottom + boxH],
      180: [left + boxW, bottom + boxH],
      270: [left + boxW, bottom],
    };
    const [x, y] = anchor[rotation];
    page.drawImage(image, { x, y, width: drawW, height: drawH, rotate: degrees(-rotation) });
    onProgress(i + 1);
    // Yield so the progress text can paint.
    await new Promise((r) => setTimeout(r, 0));
  }
  return doc.save();
}
