import { defineConfig } from "@playwright/test";

/** A scene in rough 3D, from the switch to the picture on the stage, with the real server, the real worker and its real browser. Run it with `npm run e2e:previs`. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../../../.run/e2e-previs",
  timeout: 180_000,
  // Filming waits for the machine, however busy it is.
  expect: { timeout: 60_000 },
  workers: 1,
  fullyParallel: false,
  retries: 1,
  reporter: [["list"]],
  projects: [
    { name: "chromium", use: { browserName: "chromium", viewport: { width: 1200, height: 820 } } },
    { name: "webkit", use: { browserName: "webkit", viewport: { width: 1200, height: 820 } } },
  ],
});
