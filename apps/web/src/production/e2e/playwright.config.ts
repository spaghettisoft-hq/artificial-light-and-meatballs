import { defineConfig } from "@playwright/test";

/** Shoots a film in real browsers, with the real worker and a provider that costs nothing. Run it with `npm run e2e:production`. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-production",
  timeout: 120_000,
  expect: { timeout: 30_000 },
  // One paid job runs at a time, so tests side by side would only wait for each other.
  workers: 1,
  fullyParallel: false,
  // Playwright's WebKit sometimes stalls while opening a page. A second try is reported as flaky.
  retries: 1,
  reporter: [["list"]],
  projects: [
    { name: "chromium", use: { browserName: "chromium", viewport: { width: 1200, height: 800 } } },
    { name: "webkit", use: { browserName: "webkit", viewport: { width: 1200, height: 800 } } },
  ],
});
