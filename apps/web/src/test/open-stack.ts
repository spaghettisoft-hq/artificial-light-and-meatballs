import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import * as z from "zod/mini";

export const repo = join(import.meta.dirname, "../../../..");
const addresses = z.object({ url: z.string(), api: z.string(), sessionFile: z.string(), dataDir: z.string() });

type Options = {
  env?: NodeJS.ProcessEnv;
  /** A folder that belongs to this stack and goes when it does. */
  folder?: string;
  script?: string;
  waitMs?: number;
};

/** Runs `dev-stack.mjs` until `stop`. A stack that doesn't start is stopped too, so nothing is left running. */
export async function openStack(args: readonly string[], { env, folder, script = join(repo, "scripts/dev-stack.mjs"), waitMs = 300_000 }: Options = {}) {
  const child = spawn(process.execPath, [script, "--json", ...args], {
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", process.env.ALM_E2E_LOUD ? "inherit" : "ignore"],
  });
  const gone = once(child, "exit");
  const stop = async (): Promise<void> => {
    child.kill("SIGTERM");
    await gone;
    if (folder) await rm(folder, { recursive: true, force: true });
  };
  try {
    const died = gone.then(() => Promise.reject(new Error("The stack stopped before it was up. Set ALM_E2E_LOUD=1 to see why.")));
    const line = once(createInterface({ input: child.stdout }), "line", { signal: AbortSignal.timeout(waitMs) });
    const [first] = await Promise.race([line, died]);
    return { ...addresses.parse(JSON.parse(String(first))), stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
