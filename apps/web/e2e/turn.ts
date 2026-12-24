import { mkdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "../src/test/browser";

/*
 * A worker takes whatever is next in line, so two of these at a time would finish each other's jobs, in the
 * other browser too. They have a process each. A folder can be made only once, so whoever makes it has the turn.
 */
const TURN = join(tmpdir(), "alm-e2e-run");
/** Longer than any test. Whoever left it that long ago was killed. */
const LEFT_MS = 60_000;

/** Longer than any line of them. */
const LINE_MS = 600_000;

/** Call once in a file whose tests take such jobs, or count on who the writers are. */
export function takeTurns(): void {
  let isMine = false;
  test.beforeEach(async () => {
    const { timeout } = test.info();
    const came = Date.now();
    // Standing in line is not a test's own time.
    test.setTimeout(timeout + LINE_MS);
    while (!isMine) {
      isMine = await take();
      if (!isMine) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    test.setTimeout(timeout + Date.now() - came);
  });
  test.afterEach(async () => {
    if (isMine) await rm(TURN, { recursive: true, force: true });
    isMine = false;
  });
}

async function take(): Promise<boolean> {
  try {
    await mkdir(TURN);
    return true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
  }
  const made = await stat(TURN).catch(() => undefined);
  if (made && Date.now() - made.mtimeMs > LEFT_MS) await rm(TURN, { recursive: true, force: true });
  return false;
}
