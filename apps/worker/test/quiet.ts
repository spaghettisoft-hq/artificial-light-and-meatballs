import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const folder = mkdtempSync(join(tmpdir(), "alm-log-"));
const file = join(folder, "worker.log");
process.env.ALM_LOG_FILE = file;

/** Where a process that a test starts writes what it says. */
export const quietly = openSync(file, "a");

// Many tests make a job fail on purpose, and that must not bury a real failure. So the log is only
// shown when a test in this file did not pass.
process.on("exit", (code) => {
  closeSync(quietly);
  if (code !== 0 || process.exitCode) console.error(readFileSync(file, "utf8"));
  rmSync(folder, { recursive: true, force: true });
});
