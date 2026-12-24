import { appendFileSync, renameSync, statSync, truncateSync } from "node:fs";

const MOST_BYTES = 10_000_000;
const OLD_FILES = 4;

// Whoever was reading may be gone. That is no reason to stop.
process.stdout.on("error", () => undefined);

/**
 * One JSON object on each line, in `ALM_LOG_FILE` or on standard output. It never throws, because a
 * full disk must not decide what happens to a job.
 */
export function log(message: string, facts: Readonly<Record<string, unknown>> = {}): void {
  const line = JSON.stringify({ at: new Date().toISOString(), message, ...facts });
  const file = process.env.ALM_LOG_FILE;
  try {
    if (!file) return console.log(line);
    if (sizeOf(file) > MOST_BYTES) rotate(file);
    appendFileSync(file, `${line}\n`);
  } catch {
    // There is nowhere left to say so.
  }
}

/** Everything about an error, for the log only. People see a plain message. */
export function detail(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause === undefined ? "" : `\nbecause ${detail(error.cause)}`;
  return (error.stack ?? error.message) + cause;
}

/** launchd holds its own log open for what a crash prints, so that one is emptied in place. */
export function capLog(path: string | undefined): void {
  try {
    if (path && sizeOf(path) > MOST_BYTES) truncateSync(path);
  } catch {
    // It only saves room.
  }
}

/** `worker.log` becomes `worker.log.1`, and the oldest falls off the end. */
export function rotate(path: string): void {
  for (let age = OLD_FILES; age > 0; age--) {
    const from = age === 1 ? path : `${path}.${age - 1}`;
    if (sizeOf(from) > 0) renameSync(from, `${path}.${age}`);
  }
}

function sizeOf(path: string): number {
  return statSync(path, { throwIfNoEntry: false })?.size ?? 0;
}
