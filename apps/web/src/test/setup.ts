import "fake-indexeddb/auto";
import { vi } from "vitest";

// Wait for the app, however busy the machine is. Something that never comes still fails. A test that
// sets a time of its own only gives up sooner, and then fails on a busy machine.
const PATIENCE = 20_000;
const waitFor = vi.waitFor;
vi.waitFor = (check, options) => waitFor(check, typeof options === "number" ? options : { timeout: PATIENCE, ...options });

// A test with nothing to show says `// @vitest-environment node` and skips the page and React.
if (typeof document !== "undefined") (await import("./page")).setUpPage(PATIENCE);
