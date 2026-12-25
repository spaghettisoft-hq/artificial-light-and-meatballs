import { defineConfig } from "@playwright/test";

/**
 * The first run in real browsers, on a real and empty studio for each test. There is no worker, no model and no
 * download, because nothing in it may need one. Run it with `npm run e2e:onboarding`.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./build.ts",
  outputDir: "../../../.run/e2e-onboarding",
  timeout: 90_000,
  expect: { timeout: 10_000 },
  workers: 2,
  reporter: [["list"]],
  use: { viewport: { width: 1200, height: 820 }, actionTimeout: 10_000 },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
