import { defineConfig } from "astro/config";
import preact from "@astrojs/preact";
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
  integrations: [preact()],
  vite: { plugins: [tailwindcss()] },
});
