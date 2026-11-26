import { defineConfig } from "astro/config";
import preact from "@astrojs/preact";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";

// Site origin comes from PUBLIC_SITE_URL. Never hardcode the production domain.
const site = process.env.PUBLIC_SITE_URL || "http://localhost:8787";

export default defineConfig({
  site,
  output: "static",
  trailingSlash: "never",
  build: { format: "file" },
  i18n: {
    defaultLocale: "en",
    locales: ["en", "ar"],
    routing: { prefixDefaultLocale: false },
  },
  integrations: [
    preact(),
    sitemap({
      // hreflang alternates in the sitemap, only between pages that exist in both locales.
      i18n: { defaultLocale: "en", locales: { en: "en", ar: "ar" } },
      // 404 pages are noindex and must not be listed.
      filter: (page) => !/\/404\/?$/.test(page) && !page.includes("/__test"),
    }),
  ],
  vite: { plugins: [tailwindcss()] },
});
