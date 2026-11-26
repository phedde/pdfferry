// Renders the Open Graph images (1200x630) with Playwright's Chromium.
// Run once after changing the design:  node apps/web/scripts/og-image.mjs
import { chromium } from "@playwright/test";
import { mkdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const pub = fileURLToPath(new URL("../public/", import.meta.url));
const font = (f) => `data:font/woff2;base64,${readFileSync(pub + "fonts/" + f).toString("base64")}`;
const logo = readFileSync(pub + "favicon.svg", "utf8");

const card = ({ lang, dir, title, sub, chips }) => `<!doctype html>
<html lang="${lang}" dir="${dir}"><head><meta charset="utf-8"><style>
@font-face { font-family: Inter; src: url(${font("inter-latin.woff2")}); font-weight: 100 900; }
@font-face { font-family: Naskh; src: url(${font("naskh-arabic.woff2")}); font-weight: 400 700; }
@font-face { font-family: Kufi; src: url(${font("kufi-arabic.woff2")}); font-weight: 100 900; }
* { margin: 0; box-sizing: border-box; }
body { width: 1200px; height: 630px; font-family: ${lang === "ar" ? "Naskh, Inter" : "Inter"}, sans-serif;
  background: linear-gradient(135deg, #eef6ff 0%, #ffffff 55%, #d9eaff 100%); color: #0f2a5c;
  padding: 80px 90px; display: flex; flex-direction: column; justify-content: space-between; }
.brand { display: flex; align-items: center; gap: 22px; font: 800 44px Inter; direction: ltr; align-self: flex-start; }
.brand svg { width: 84px; height: 84px; }
h1 { ${lang === "ar" ? "font-family: Kufi, Inter, sans-serif;" : ""} font-size: ${lang === "ar" ? 64 : 72}px; font-weight: 800; line-height: 1.15; letter-spacing: ${lang === "ar" ? 0 : -1.5}px; max-width: 980px; }
p { font-size: 32px; color: #334155; margin-top: 22px; }
.chips { display: flex; gap: 14px; flex-wrap: wrap; }
.chips span { font: 600 26px Inter; background: #174bab; color: #fff; border-radius: 999px; padding: 10px 24px; }
</style></head><body>
<div class="brand">${logo}<span>PDF Ferry</span></div>
<div><h1>${title}</h1><p>${sub}</p></div>
<div class="chips">${chips.map((c) => `<span>${c}</span>`).join("")}</div>
</body></html>`;

const variants = [
  {
    file: "default.png",
    lang: "en",
    dir: "ltr",
    title: "Convert ebooks, comics and images to PDF",
    sub: "Free, fast and private. Files are deleted within 1 hour.",
    chips: ["EPUB", "MOBI", "AZW3", "FB2", "CBZ", "CBR", "DjVu", "JPG", "HEIC"],
  },
  {
    file: "default-ar.png",
    lang: "ar",
    dir: "rtl",
    title: "حوّل الصور والكتب الإلكترونية إلى PDF مجانًا",
    sub: "سريع وخاص. تُنشأ ملفات PDF من الصور داخل متصفحك.",
    chips: ["JPG", "PNG", "HEIC", "EPUB"],
  },
];

mkdirSync(pub + "og", { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
for (const v of variants) {
  await page.setContent(card(v));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: pub + "og/" + v.file });
  console.log("wrote og/" + v.file);
}
await browser.close();
