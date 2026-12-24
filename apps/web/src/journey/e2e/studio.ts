import { execFileSync } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAgents } from "../../../../worker/test/fake-agents";
import { openStack, repo } from "../../test/open-stack";
import { SCENES } from "./writers";

/**
 * An empty studio with everybody in it: the real API, database and worker, and the app as the director gets
 * it. The writers follow a script and the provider costs nothing. It stops exactly what it started.
 *
 * Unlike the other suites it refuses a studio that is already up. It approves spending and casts
 * people, and on a real one that would be the director's money and the director's cast.
 */
export default async function startStudio(): Promise<() => Promise<void>> {
  const given = ["ALM_E2E_URL", "ALM_E2E_API", "ALM_E2E_AGENTS"].filter((name) => process.env[name]);
  if (given.length > 0) throw new Error(`This suite spends, so it only runs in a studio it made itself. Unset ${given.join(" and ")}.`);
  execFileSync(process.execPath, [join(repo, "apps/web/node_modules/vite/bin/vite.js"), "build", "--logLevel", "error", join(repo, "apps/web")], { stdio: "inherit" });
  const folder = await mkdtemp(join(tmpdir(), "alm-journey-"));
  const agents = await fakeAgents(folder);
  await agents.play([...SCENES]);
  const args = ["--no-seed", "--web", "built", "--worker", join(repo, "apps/worker/test/fake-worker.ts")];
  const env = { ALM_FAKE_FOLDER: join(folder, "records"), ALM_FAKE_SECONDS: "2", ALM_WORK_DIR: join(folder, "work"), ALM_CONFIRMED_PROVIDERS: "higgsfield,codex" };
  const { url, api, stop } = await openStack(args, { env, folder });
  Object.assign(process.env, { ALM_E2E_URL: url, ALM_E2E_API: api, ALM_E2E_AGENTS: join(folder, "bin") });
  return stop;
}
