import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));

test.describe("EN converter pages", () => {
  test("EPUB upload produces a downloadable PDF", async ({ page }) => {
    await page.goto("/epub-to-pdf");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("EPUB to PDF Converter");

    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose files" }).click();
    await (await chooser).setFiles(fixture("sample.epub"));
    await page.getByLabel("Page size").selectOption("a5");
    await page.getByRole("button", { name: "Convert to PDF" }).click();

    const link = page.getByRole("link", { name: /Download sample\.epub/ });
    await expect(link).toBeVisible();
    await expect(page.getByText("Files are deleted automatically within 1 hour.")).toBeVisible();

    const download = page.waitForEvent("download");
    await link.click();
    const file = await download;
    expect(file.suggestedFilename()).toBe("sample.pdf");
    const bytes = readFileSync((await file.path())!);
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(1024);
  });

  test("DRM-protected EPUB shows a plain error message", async ({ page }) => {
    await page.goto("/epub-to-pdf");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose files" }).click();
    await (await chooser).setFiles(fixture("drm-adept.epub"));
    await page.getByRole("button", { name: "Convert to PDF" }).click();
    // The message shows in the file list (and is also announced in the sr-only live region).
    await expect(page.locator("[data-tool] li").getByText(/This book is copy-protected \(DRM\), so we can't convert it/)).toBeVisible();
    await expect(page.getByRole("link", { name: /Download/ })).toHaveCount(0);
  });

  test("wrong file type is refused before upload", async ({ page }) => {
    await page.goto("/mobi-to-pdf");
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Choose files" }).click();
    await (await chooser).setFiles(fixture("sample.epub"));
    await expect(page.getByRole("alert")).toContainText("sample.epub isn't a supported file type here.");
    await expect(page.getByRole("button", { name: "Convert to PDF" })).toBeDisabled();
  });

  test("keyboard-only flow: choose, convert, download", async ({ page }) => {
    await page.goto("/epub-to-pdf");
    // Tab from the top of the page to the "Choose files" button.
    const choose = page.getByRole("button", { name: "Choose files" });
    for (let i = 0; i < 40 && !(await choose.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(choose).toBeFocused();

    const chooser = page.waitForEvent("filechooser");
    await page.keyboard.press("Enter");
    await (await chooser).setFiles(fixture("sample.epub"));

    const convert = page.getByRole("button", { name: "Convert to PDF" });
    for (let i = 0; i < 10 && !(await convert.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(convert).toBeFocused();
    await page.keyboard.press("Enter");

    const link = page.getByRole("link", { name: /Download sample\.epub/ });
    await expect(link).toBeVisible();
    await link.focus();
    const download = page.waitForEvent("download");
    await page.keyboard.press("Enter");
    expect((await download).suggestedFilename()).toBe("sample.pdf");
  });

  test("every EN page has one h1, a canonical and a unique title", async ({ page }) => {
    const paths = ["/", "/epub-to-pdf", "/mobi-to-pdf", "/azw3-to-pdf", "/fb2-to-pdf", "/cbz-to-pdf", "/cbr-to-pdf", "/djvu-to-pdf", "/privacy", "/terms", "/about"];
    const titles = new Set<string>();
    for (const p of paths) {
      await page.goto(p);
      await expect(page.locator("h1")).toHaveCount(1);
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", new RegExp(`${p === "/" ? "/$" : p + "$"}`));
      titles.add(await page.title());
    }
    expect(titles.size).toBe(paths.length);
  });
});
