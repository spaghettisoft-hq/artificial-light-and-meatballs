import { defineConfig } from "@playwright/test";

/**
 * Talks to the idea box in real browsers, with the real server, worker and listening model. The voice is a
 * scratch one. Nothing records and nothing is heard. Run it with `npm run e2e:memo`.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-memo",
  timeout: 90_000,
  expect: { timeout: 20_000 },
  // One of them measures how long words take.
  workers: 1,
  retries: 1,
  reporter: [["list"]],
  use: { viewport: { width: 1200, height: 820 }, actionTimeout: 10_000 },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
