import { defineConfig } from "@playwright/test";

/**
 * The first run in real browsers, on a real and empty studio for each test. `welcome.e2e.ts` has no worker, no model
 * and no download, because the first two steps may not need one. `steps.e2e.ts` has the real worker, and everybody it
 * could ask or pay is a fake on this machine. Run it with `npm run e2e:onboarding`.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./build.ts",
  outputDir: "../../../.run/e2e-onboarding",
  timeout: 90_000,
  // In CI the first start of a browser on a busy machine can be slow. A second try is reported as flaky.
  retries: process.env.CI ? 1 : 0,
  expect: { timeout: 10_000 },
  workers: 2,
  reporter: [["list"]],
  use: { viewport: { width: 1200, height: 820 }, actionTimeout: 10_000 },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
