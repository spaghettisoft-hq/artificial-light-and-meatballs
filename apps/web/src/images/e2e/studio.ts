import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import * as z from "zod/mini";

const repo = join(import.meta.dirname, "../../../../..");
const stack = z.object({ url: z.string(), api: z.string() });

/** Starts a throwaway studio with a worker that makes files, fills it with the demo, and stops exactly what it started. */
export default async function startStudio(): Promise<() => Promise<void>> {
  const work = mkdtempSync(join(tmpdir(), "alm-e2e-work-"));
  // The provider is a fake one that costs nothing.
  const env = { ...process.env, ALM_WORK_DIR: join(work, "work"), ALM_FAKE_FOLDER: join(work, "records"), ALM_FAKE_SECONDS: "2" };
  const child: ChildProcess = spawn(process.execPath, [join(repo, "scripts/dev-stack.mjs"), "--json", "--worker", "apps/worker/test/fake-worker.ts"], { stdio: ["ignore", "pipe", "ignore"], env });
  if (!child.stdout) throw new Error("The studio has no output to read.");
  const [line] = await once(createInterface({ input: child.stdout }), "line", { signal: AbortSignal.timeout(300_000) });
  const { url, api } = stack.parse(JSON.parse(String(line)));
  execFileSync(process.execPath, [join(repo, "apps/web/demo/demo.mjs"), url], { stdio: "ignore" });
  process.env.ALM_E2E_URL = url;
  process.env.ALM_E2E_API = api;
  return async () => {
    child.kill("SIGTERM");
    await once(child, "exit");
    rmSync(work, { recursive: true, force: true });
  };
}
