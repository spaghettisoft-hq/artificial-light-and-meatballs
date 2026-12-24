import { defineConfig } from "@playwright/test";

/**
 * Goes through the scenes of a film in real browsers, with the real server. A pretend crew answers what he
 * says and draws, so nothing here reaches a model. Run it with `npm run e2e:cards`.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-cards",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 3,
  reporter: [["list"]],
  use: { viewport: { width: 1200, height: 820 }, actionTimeout: 5000 },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
