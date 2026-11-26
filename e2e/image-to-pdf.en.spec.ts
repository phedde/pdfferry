import { expect, test, type Request } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";

const img = (name: string) => fileURLToPath(new URL(`./fixtures/images/${name}`, import.meta.url));
const FILES = ["1-red.jpg", "2-green.jpg", "3-blue-rotated.jpg", "4-yellow.png", "5-purple.heic"].map(img);

// "Same as the image" pages are image px * 0.75 pt. Widths differ per image, so sizes prove the order.
// Image 3 is stored 520x420 with EXIF orientation 6, so it must come out upright: 420x520 px.
const EXPECTED = [
  [400, 500],
  [410, 500],
  [420, 520],
  [430, 500],
  [440, 500],
].map(([w, h]) => [w * 0.75, h * 0.75]);

async function pageSizes(pdfPath: string) {
  const doc = await PDFDocument.load(readFileSync(pdfPath));
  return doc.getPages().map((p) => {
    const { width, height } = p.getSize();
    return [Math.round(width * 10) / 10, Math.round(height * 10) / 10];
  });
}

test.describe("Image to PDF (browser only)", () => {
  test("3 JPG + 1 PNG + 1 HEIC make a correct 5-page PDF in order, with no image data sent", async ({ page }) => {
    const requests: Request[] = [];
    page.on("request", (r) => requests.push(r));

    await page.goto("/image-to-pdf");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose images" }).click();
    await (await chooser).setFiles(FILES);

    await expect(page.locator("[data-image-tool] ol > li")).toHaveCount(5);
    // HEIC decodes in the browser; the Create button unlocks when it's done.
    const create = page.getByRole("button", { name: "Create PDF" });
    await expect(create).toBeEnabled();
    await create.click();

    const link = page.getByRole("link", { name: /Download PDF/ });
    await expect(link).toBeVisible();
    await expect(page.locator("[data-image-tool] p:not(.sr-only)", { hasText: "Your PDF is ready: 5 pages" })).toBeVisible();
    const download = page.waitForEvent("download");
    await link.click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("images.pdf");
    expect(await pageSizes((await file.path())!)).toEqual(EXPECTED);

    // Privacy guarantee: only GETs for page assets, never a request carrying image bytes.
    const sent = requests.filter((r) => r.method() !== "GET" || (r.postDataBuffer()?.length ?? 0) > 0);
    expect(sent.map((r) => `${r.method()} ${r.url()}`)).toEqual([]);
    for (const r of requests) {
      const u = new URL(r.url());
      if (!u.protocol.startsWith("http")) continue; // blob: and data: URLs are local
      expect(u.origin).toBe("http://localhost:8787");
    }
  });

  test("reorder with the keyboard buttons and rotate a page", async ({ page }) => {
    await page.goto("/image-to-pdf");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose images" }).click();
    await (await chooser).setFiles([FILES[0], FILES[1]]);

    await page.getByRole("button", { name: "Move image 1 later" }).click();
    await expect(page.locator("[aria-live=polite]").last()).toHaveText("Image moved to position 2.");
    await page.getByRole("button", { name: "Rotate image 1" }).click(); // now the green 410x500 image
    await page.getByRole("button", { name: "Create PDF" }).click();

    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: /Download PDF/ }).click();
    expect(await pageSizes((await (await download).path())!)).toEqual([
      [500 * 0.75, 410 * 0.75], // green, rotated a quarter turn
      [400 * 0.75, 500 * 0.75], // red
    ]);
  });

  test("A4 with margins fits each image on a standard page", async ({ page }) => {
    await page.goto("/image-to-pdf");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose images" }).click();
    await (await chooser).setFiles([FILES[0]]);
    await page.getByLabel("Page size").selectOption("a4");
    await page.getByLabel("Margin").selectOption("normal");
    await page.getByRole("button", { name: "Create PDF" }).click();
    const download = page.waitForEvent("download");
    await page.getByRole("link", { name: /Download PDF/ }).click();
    expect(await pageSizes((await (await download).path())!)).toEqual([[595.3, 841.9]]);
  });
});
