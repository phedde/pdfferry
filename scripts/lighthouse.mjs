// Lighthouse budgets (plan 8.4), mobile, against a running `pnpm dev` (or BASE_URL).
// Fails when Performance < 90, SEO < 100, Accessibility < 95, or initial JS > 80 KB.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const BASE = process.env.BASE_URL || "http://localhost:8787";
const PAGES = ["/epub-to-pdf", "/image-to-pdf", "/ar/image-to-pdf"];
const BUDGET = { performance: 90, seo: 100, accessibility: 95, jsKb: 80 };
const out = mkdtempSync(join(tmpdir(), "pdfferry-lh-"));
let failed = false;

for (const path of PAGES) {
  const file = join(out, path.replaceAll("/", "_") + ".json");
  execFileSync(
    "npx",
    ["lighthouse", BASE + path, "--quiet", "--chrome-flags=--headless=new", "--only-categories=performance,seo,accessibility", "--output=json", `--output-path=${file}`],
    { env: { ...process.env, CHROME_PATH: chromium.executablePath() }, stdio: "ignore" },
  );
  const r = JSON.parse(readFileSync(file, "utf8"));
  const score = (k) => Math.round((r.categories[k].score ?? 0) * 100);
  // Initial JS = scripts loaded before interaction (lazy chunks like pdf-lib and the HEIC decoder aren't requested).
  const jsKb = Math.round(
    r.audits["network-requests"].details.items.filter((i) => i.resourceType === "Script").reduce((s, i) => s + i.transferSize, 0) / 1024,
  );
  const res = { performance: score("performance"), seo: score("seo"), accessibility: score("accessibility"), jsKb };
  const bad = [
    res.performance < BUDGET.performance && "performance",
    res.seo < BUDGET.seo && "seo",
    res.accessibility < BUDGET.accessibility && "accessibility",
    res.jsKb > BUDGET.jsKb && "js",
  ].filter(Boolean);
  console.log(`${path.padEnd(18)} perf ${res.performance}  seo ${res.seo}  a11y ${res.accessibility}  js ${res.jsKb} KB  ${bad.length ? "FAIL: " + bad.join(", ") : "ok"}`);
  if (bad.length) failed = true;
}
process.exit(failed ? 1 : 0);
