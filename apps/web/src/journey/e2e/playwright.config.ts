import { defineConfig } from "@playwright/test";

/**
 * Makes a whole commercial, from one line to a file, in a real browser with everybody pretending.
 * Run it with `npm run e2e:journey`. It always makes a studio of its own.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-journey",
  timeout: 300_000,
  expect: { timeout: 30_000 },
  workers: 1,
  reporter: [["list"]],
  use: { viewport: { width: 1200, height: 800 }, actionTimeout: 10_000, screenshot: "only-on-failure" },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
