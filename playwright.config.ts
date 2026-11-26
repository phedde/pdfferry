import { defineConfig, devices } from "@playwright/test";

// E2E against `wrangler dev` (containers run locally through Docker).
// Conversions run under amd64 emulation on Apple Silicon, so timeouts are generous.
export default defineConfig({
  testDir: "e2e",
  timeout: 180_000,
  expect: { timeout: 120_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: "http://localhost:8787",
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:8787/api/health",
    reuseExistingServer: true,
    timeout: 600_000,
  },
});
