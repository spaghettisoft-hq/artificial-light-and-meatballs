import { mkdtempSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmWithRetry } from "../process.ts";

const OURS = /^alm-pack-(\d+)-/;

/**
 * A folder for whatever a model's program puts down for a moment, such as copies of the director's own clips. It names the process that
 * made it, so whoever starts next finds what was left when that one was ended without a word. Only this user can read it.
 */
export const openScratch = (): string => mkdtempSync(join(tmpdir(), `alm-pack-${process.pid}-`));

/** Removes the folders of processes that are gone. */
export async function clearScratch(): Promise<void> {
  for (const name of await readdir(tmpdir()).catch(() => [])) {
    const pid = Number(OURS.exec(name)?.[1]);
    if (pid && !isAlive(pid)) await rmWithRetry(join(tmpdir(), name), { recursive: true }).catch(() => undefined);
  }
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    // Somebody else's is there too.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}
