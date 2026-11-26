import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "../../wrangler.jsonc" },
        miniflare: {
          // The pool's bundled workerd lags wrangler's; it supports dates up to 2026-08-22 (see DECISIONS.md).
          compatibilityDate: "2026-08-22",
          bindings: {
            TEST_MIGRATIONS: migrations,
            TURNSTILE_SECRET: "test-secret",
            SESSION_HMAC_KEY: "test-hmac-key-0123456789abcdef0123456789",
            IP_SALT: "test-salt",
          },
        },
      }),
    ],
    test: { setupFiles: ["./test/setup.ts"] },
  };
});
