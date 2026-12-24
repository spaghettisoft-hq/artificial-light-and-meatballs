import { defineConfig } from "@playwright/test";

/**
 * Splicey in real browsers, with the real server. A pretend brain answers from the map it is sent, so nothing
 * here reaches a model. Run it with `npm run e2e:splicey`.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-splicey",
  timeout: 40_000,
  expect: { timeout: 8000 },
  fullyParallel: true,
  workers: 3,
  reporter: [["list"]],
  use: { viewport: { width: 1200, height: 820 }, actionTimeout: 4000 },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
