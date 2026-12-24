import { defineConfig } from "@playwright/test";

/** From a dropped clip to a file, in real browsers with the real worker and writers that follow a script. Run it with `npm run e2e:memes`. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-memes",
  timeout: 90_000,
  // The tests share one studio and one worker.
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
