import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";

const img = (name: string) => fileURLToPath(new URL(`./fixtures/images/${name}`, import.meta.url));
const AR_PAGES = ["/ar", "/ar/image-to-pdf", "/ar/epub-to-pdf"];

const box = async (page: Page, selector: string) => (await page.locator(selector).first().boundingBox())!;

test.describe("Arabic RTL", () => {
  for (const path of AR_PAGES) {
    test(`${path} renders right to left`, async ({ page }) => {
      await page.goto(path);
      await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
      await expect(page.locator("html")).toHaveAttribute("lang", "ar");
      const width = page.viewportSize()!.width;

      // Logo sits on the right, language switch on the left.
      const logo = await box(page, "header a[href='/ar']");
      const lang = await box(page, "header a[hreflang='en']");
      expect(logo.x).toBeGreaterThan(width / 2);
      expect(lang.x + lang.width).toBeLessThan(width / 2);

      // Heading text starts at the right edge of its column.
      const h1 = page.locator("h1");
      expect(await h1.evaluate((el) => getComputedStyle(el).direction)).toBe("rtl");
      const range = await h1.evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        const t = r.getBoundingClientRect();
        const b = el.getBoundingClientRect();
        return { textRight: t.right, boxRight: b.right };
      });
      expect(Math.abs(range.boxRight - range.textRight)).toBeLessThan(2);

      // Arabic font is the one in use.
      expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toContain("Noto Naskh Arabic");
      expect(await h1.evaluate((el) => getComputedStyle(el).fontFamily)).toContain("Noto Kufi Arabic");

      // No horizontal overflow (a common mirroring bug).
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

      await expect(page).toHaveScreenshot(`${path.replaceAll("/", "_")}.png`, { fullPage: true, maxDiffPixelRatio: 0.01 });
    });
  }

  test("image to PDF with 3 images: thumbnails flow right to left, PDF keeps the order", async ({ page }) => {
    await page.goto("/ar/image-to-pdf");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "اختر الصور" }).click();
    await (await chooser).setFiles([img("1-red.jpg"), img("2-green.jpg"), img("3-blue-rotated.jpg")]);

    const items = page.locator("[data-image-tool] ol > li");
    await expect(items).toHaveCount(3);
    const [a, b] = [(await items.nth(0).boundingBox())!, (await items.nth(1).boundingBox())!];
    expect(a.x).toBeGreaterThan(b.x); // image 1 is right of image 2

    await page.getByRole("button", { name: "أنشئ ملف PDF" }).click();
    const link = page.getByRole("link", { name: /تنزيل PDF/ });
    await expect(link).toBeVisible();
    const download = page.waitForEvent("download");
    await link.click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("صور.pdf");
    const doc = await PDFDocument.load(readFileSync((await file.path())!));
    expect(doc.getPages().map((p) => Math.round(p.getSize().width))).toEqual([300, 308, 315]);
  });

  test("hreflang pairs and language switch", async ({ page }) => {
    await page.goto("/ar/epub-to-pdf");
    await expect(page.locator('link[hreflang="en"]')).toHaveAttribute("href", /\/epub-to-pdf$/);
    await expect(page.locator('link[hreflang="x-default"]')).toHaveAttribute("href", /\/epub-to-pdf$/);
    await page.locator("header a[hreflang='en']").click();
    await expect(page).toHaveURL(/\/epub-to-pdf$/);
    await expect(page.locator('link[hreflang="ar"]')).toHaveAttribute("href", /\/ar\/epub-to-pdf$/);
    // EN-only pages have no alternates and switch to the Arabic home.
    await page.goto("/mobi-to-pdf");
    await expect(page.locator('link[rel="alternate"]')).toHaveCount(0);
    await expect(page.locator("header a[hreflang='ar']")).toHaveAttribute("href", "/ar");
  });
});
