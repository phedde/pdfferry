// Writes dist/_headers (Workers Static Assets header rules) after `astro build`.
// Staging (PUBLIC_NOINDEX=true): X-Robots-Tag: noindex on every static response.
// The Worker adds the same header to /api/* when its NOINDEX var is "true".
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const noindex = process.env.PUBLIC_NOINDEX === "true";

const rules = [
  "/*",
  "  X-Content-Type-Options: nosniff",
  "  Referrer-Policy: strict-origin-when-cross-origin",
  ...(noindex ? ["  X-Robots-Tag: noindex"] : []),
  "",
  // Fingerprinted build assets never change: cache for a year.
  "/_astro/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  "",
  "/fonts/*",
  "  Cache-Control: public, max-age=31536000, immutable",
  "",
];
writeFileSync(dist + "_headers", rules.join("\n"));
console.log(`postbuild: wrote _headers (noindex: ${noindex})`);
