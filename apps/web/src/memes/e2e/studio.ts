import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import * as z from "zod/mini";
import { fakeAgents } from "../../../../worker/test/fake-agents";

const repo = join(import.meta.dirname, "../../../../..");
const stack = z.object({ url: z.string() });

const says = (caption: string, second = "") => ({ seen: "A square moves.", drafts: ["1", "2", "3", "4", "5", "6"], picture: 0, caption, second, from: 1, to: 3 });

/** A throwaway studio with the real worker. Only the writers are pretend, so a run costs nothing. */
export default async function startStudio(): Promise<() => Promise<void>> {
  const folder = await mkdtemp(join(tmpdir(), "alm-e2e-memes-"));
  const agents = await fakeAgents(folder);
  await agents.play([
    { tool: "claude", when: "black type on white", say: says("the contractor said it was fine") },
    { tool: "claude", when: "huge type across the top", say: says("incident report", "no incident") },
    { tool: "codex", say: says("I moved one paragraph") },
  ]);
  const script = [join(repo, "scripts/dev-stack.mjs"), "--json", "--no-seed", "--worker", "apps/worker/src/main.ts"];
  const env = { ...process.env, ALM_WORK_DIR: join(folder, "work") };
  const child: ChildProcess = spawn(process.execPath, script, { stdio: ["ignore", "pipe", "ignore"], env });
  if (!child.stdout) throw new Error("The studio has no output to read.");
  const [line] = await once(createInterface({ input: child.stdout }), "line", { signal: AbortSignal.timeout(300_000) });
  process.env.ALM_E2E_URL = stack.parse(JSON.parse(String(line))).url;
  return async () => {
    child.kill("SIGTERM");
    await once(child, "exit");
    await rm(folder, { recursive: true, force: true });
  };
}
