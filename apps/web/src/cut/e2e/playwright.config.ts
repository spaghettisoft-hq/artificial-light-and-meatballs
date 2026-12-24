import { defineConfig } from "@playwright/test";

/** From a storyboard to a finished file, in real browsers with the real worker. Run it with `npm run e2e:cut`. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-cut",
  // A two minute film is rendered twice, on a machine that may be busy.
  timeout: 600_000,
  // Time for the app to answer, however busy the machine is.
  expect: { timeout: 20_000 },
  workers: 1,
  fullyParallel: false,
  retries: 1,
  reporter: [["list"]],
  projects: [
    { name: "chromium", use: { browserName: "chromium", viewport: { width: 1200, height: 800 } } },
    { name: "webkit", use: { browserName: "webkit", viewport: { width: 1200, height: 800 } } },
  ],
});
