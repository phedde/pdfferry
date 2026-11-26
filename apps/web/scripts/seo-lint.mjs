// Build-time SEO and content lint. Run after `astro build`:  node scripts/seo-lint.mjs
// Checks built HTML (titles, descriptions, canonicals, JSON-LD) and content JSON (rules from plan 9.2).
// Sitemap and hreflang pair checks are added in P5/P6.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(ROOT, "dist");
const CONTENT = join(ROOT, "src/content/converters");
const errors = [];
const err = (where, msg) => errors.push(`${where}: ${msg}`);

const walk = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

// ---- Built HTML -------------------------------------------------------------
const pages = walk(DIST).filter((p) => p.endsWith(".html") && !p.includes("__test"));
const titles = new Map();
const descs = new Map();
for (const file of pages) {
  const html = readFileSync(file, "utf8");
  const where = relative(DIST, file);
  const is404 = /404\.html$/.test(file);
  const lang = html.match(/<html[^>]*lang="([^"]+)"/)?.[1];
  const title = html.match(/<title>([^<]*)<\/title>/)?.[1]?.trim();
  const desc = html.match(/<meta name="description" content="([^"]*)"/)?.[1];
  if (!lang) err(where, "missing <html lang>");
  if (!title) err(where, "missing <title>");
  if (!desc) err(where, "missing meta description");
  if (title && lang === "en" && title.length > 60) err(where, `title is ${title.length} chars (max 60): "${title}"`);
  if (desc && desc.length > 160) err(where, `description is ${desc.length} chars (max 160)`);
  if (title) titles.set(title, [...(titles.get(title) ?? []), where]);
  if (desc) descs.set(desc, [...(descs.get(desc) ?? []), where]);
  const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
  if (!is404 && !canonical) err(where, "missing canonical");
  if (canonical) {
    const expected = "/" + where.replace(/\.html$/, "").replace(/(^|\/)index$/, "");
    const got = new URL(canonical).pathname;
    if (got !== expected.replace(/\/$/, "") && !(expected === "/" && got === "/")) err(where, `canonical path ${got}, expected ${expected}`);
  }
  if ((html.match(/<h1[\s>]/g) ?? []).length !== 1) err(where, "must have exactly one <h1>");
  if (html.includes("—")) err(where, "contains an em dash");
  const isTool = /-to-pdf\.html$/.test(file);
  if (isTool) {
    const ld = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const types = ld.map((d) => d["@type"]);
    for (const t of ["SoftwareApplication", "FAQPage", "BreadcrumbList"]) if (!types.includes(t)) err(where, `missing ${t} JSON-LD`);
  }
}
// ---- hreflang pairs ---------------------------------------------------------
// Every alternate must point to a built page that lists the same alternates back (reciprocal),
// with en, ar and x-default (-> en).
const fileForPath = (p) => join(DIST, p === "/" ? "index.html" : `${p.replace(/^\//, "")}.html`);
const alternatesOf = (html) =>
  [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], new URL(m[2]).pathname]);
for (const file of pages) {
  const where = relative(DIST, file);
  const alts = alternatesOf(readFileSync(file, "utf8"));
  if (!alts.length) continue;
  const map = Object.fromEntries(alts);
  for (const k of ["en", "ar", "x-default"]) if (!map[k]) err(where, `hreflang set missing "${k}"`);
  if (map["x-default"] !== map.en) err(where, "x-default must point to the en page");
  for (const [lang, path] of alts) {
    let target;
    try {
      target = readFileSync(fileForPath(path), "utf8");
    } catch {
      err(where, `hreflang ${lang} -> ${path} does not exist`);
      continue;
    }
    const back = Object.fromEntries(alternatesOf(target));
    if (JSON.stringify(back) !== JSON.stringify(map)) err(where, `hreflang ${lang} -> ${path} is not reciprocal`);
    const tLang = target.match(/<html[^>]*lang="([^"]+)"/)?.[1];
    if (lang !== "x-default" && tLang !== lang) err(where, `hreflang ${lang} -> ${path} has lang="${tLang}"`);
  }
}

// ---- sitemap and robots -----------------------------------------------------
// Every indexable page is in the sitemap; nothing else is (no 404s, no noindex pages).
try {
  const sm = readFileSync(join(DIST, "sitemap-0.xml"), "utf8");
  const listed = new Set([...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname));
  const indexable = new Set();
  for (const file of pages) {
    const html = readFileSync(file, "utf8");
    const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
    if (/<meta name="robots" content="noindex"/.test(html) || !canonical) continue;
    indexable.add(new URL(canonical).pathname);
  }
  for (const p of indexable) if (!listed.has(p)) err("sitemap-0.xml", `missing ${p}`);
  for (const p of listed) if (!indexable.has(p)) err("sitemap-0.xml", `lists ${p}, which is not an indexable page`);
  for (const p of listed) if (p !== "/" && p.endsWith("/")) err("sitemap-0.xml", `trailing slash in ${p}`);
  const robots = readFileSync(join(DIST, "robots.txt"), "utf8");
  if (!/Disallow: \/$/m.test(robots)) {
    if (!/^Disallow: \/api\/$/m.test(robots)) err("robots.txt", "must disallow /api/");
    if (!/^Sitemap: .+\/sitemap-index\.xml$/m.test(robots)) err("robots.txt", "must point to the sitemap");
  }
} catch (e) {
  err("sitemap", `could not read sitemap or robots.txt: ${e.message}`);
}

for (const [t, where] of titles) if (where.length > 1) err(where.join(", "), `duplicate title "${t}"`);
for (const [d, where] of descs) if (where.length > 1) err(where.join(", "), `duplicate description "${d.slice(0, 50)}..."`);

// ---- Content JSON -----------------------------------------------------------
const words = (s) => s.split(/\s+/).filter(Boolean).length;
for (const file of walk(CONTENT).filter((p) => p.endsWith(".json"))) {
  const where = relative(ROOT, file);
  const raw = readFileSync(file, "utf8");
  if (raw.includes("—")) err(where, "contains an em dash");
  const c = JSON.parse(raw);
  if (c.locale === "ar" && c.needsNativeReview !== true) err(where, "Arabic content must set needsNativeReview: true");
  if (c.steps?.length !== 3) err(where, "needs exactly 3 steps");
  if (c.sections?.length < 2 || c.sections?.length > 3) err(where, "needs 2 to 3 sections");
  if (c.faqs?.length !== 5) err(where, "needs exactly 5 FAQs");
  if (!c.faqs?.some((f) => /DRM/i.test(f.q))) err(where, "needs a DRM FAQ");
  // EN: 3 related tools. AR has only 2 tool pages, so each links to the other one.
  if (c.locale === "en" ? c.related?.length !== 3 : !(c.related?.length >= 1)) err(where, "wrong number of related tools");
  for (const slug of c.related ?? []) {
    const path = c.locale === "en" ? `/${slug}` : `/ar/${slug}`;
    try {
      statSync(fileForPath(path));
    } catch {
      err(where, `related tool ${path} does not exist`);
    }
  }
  if (c.locale === "en") {
    const body = [c.intro, ...c.steps, ...c.sections.flatMap((s) => [s.h2, s.body]), ...c.faqs.flatMap((f) => [f.q, f.a])].join(" ");
    const n = words(body);
    if (n < 500 || n > 800) err(where, `explanatory content is ${n} words (want 500 to 800)`);
    // Primary keyword, e.g. "EPUB to PDF", in title, H1, intro and one H2.
    const kw = c.h1.replace(/ Converter$/, "").toLowerCase();
    const has = (s) => s.toLowerCase().includes(kw);
    if (!has(c.title)) err(where, `keyword "${kw}" missing from title`);
    if (!has(c.h1)) err(where, `keyword "${kw}" missing from h1`);
    if (!has(c.intro)) err(where, `keyword "${kw}" missing from intro`);
    if (!c.sections.some((s) => has(s.h2))) err(where, `keyword "${kw}" missing from every H2`);
  }
}

if (errors.length) {
  console.error(`SEO lint: ${errors.length} problem(s)\n` + errors.map((e) => `  - ${e}`).join("\n"));
  process.exit(1);
}
console.log(`SEO lint passed: ${pages.length} pages, content files OK.`);
