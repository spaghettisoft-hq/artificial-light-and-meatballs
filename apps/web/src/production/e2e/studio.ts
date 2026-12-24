import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAgents } from "../../../../worker/test/fake-agents";
import { openStack, repo } from "../../test/open-stack";

/** Starts a throwaway studio with the fake provider, and stops exactly what it started. */
export default async function startStudio(): Promise<() => Promise<void>> {
  const folder = await mkdtemp(join(tmpdir(), "alm-e2e-production-"));
  // Nobody real is asked how many takes a film needs, or which one came out better.
  const agents = await fakeAgents(folder);
  await agents.play([
    { when: "The shots, in order", say: { again: [{ shot: 1, why: "the look after the line" }] } },
    { when: "Take 2", say: { takes: [{ take: 1, isRight: true, what: "She looks up in time.", until: "0:02:23" }, { take: 2, isRight: true, what: "She is a little late.", until: "0:02:23" }], best: 1, why: "Her look lands." } },
    { when: "Not any more", say: { takes: [{ take: 1, isRight: false, what: "Gail has two right hands.", until: "0:02:23" }], best: 1, why: "Gail has two right hands." } },
    { say: { takes: [{ take: 1, isRight: true, what: "The rain is good.", until: "0:02:23" }], best: 1, why: "The rain is good." } },
  ]);
  const env = { ALM_FAKE_FOLDER: join(folder, "records"), ALM_FAKE_SECONDS: "3", PATH: process.env.PATH ?? "", ALM_WORK_DIR: join(folder, "work"), ALM_CONCURRENCY: "voice=0,render=0,export=0" };
  const { url, api, stop } = await openStack(["--no-seed", "--worker", join(repo, "apps/worker/test/fake-worker.ts")], { env, folder });
  Object.assign(process.env, { ALM_E2E_URL: url, ALM_E2E_API: api });
  return stop;
}
