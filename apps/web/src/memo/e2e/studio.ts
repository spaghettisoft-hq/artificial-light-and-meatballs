import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStack, repo } from "../../test/open-stack";
import { ALM_SAYS, PAUSED, SAID } from "./said";

/** Everything but listening is off, so nothing here can reach a model outside. */
const ONLY_LISTENS = ["derive", "voice", "render", "export", "pitch", "write", "crew", "notes", "panel", "quote", "generate", "draw"].map((type) => `${type}=0`).join();

/** A throwaway studio with the real worker, and somebody to talk to it. */
export default async function startStudio(): Promise<() => Promise<void>> {
  execFileSync(process.execPath, [join(repo, "apps/web/node_modules/vite/bin/vite.js"), "build", "--logLevel", "error", join(repo, "apps/web")], { stdio: "inherit" });
  const folder = await mkdtemp(join(tmpdir(), "alm-e2e-memo-"));
  execFileSync(process.execPath, [join(import.meta.dirname, "voices.mjs"), folder, ...SAID, `af_heart: ${ALM_SAYS}`], { stdio: "ignore" });
  for (const [index, words] of PAUSED.entries()) execFileSync("say", ["-v", "Samantha", "-o", join(folder, `paused-${index}.wav`), "--data-format=LEI16@24000", words]);
  const env = { ALM_WORK_DIR: join(folder, "work"), ALM_CONCURRENCY: ONLY_LISTENS };
  const { url, stop } = await openStack(["--no-seed", "--web", "built", "--worker", join(repo, "apps/worker/src/main.ts")], { env, folder });
  // He says its name, and the studio knows how it is written.
  const data = { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
  const body = JSON.stringify({ id: randomUUID(), label: "A product", ops: [{ op: "create", kind: "brand", id: randomUUID(), projectId: null, data }] });
  const made = await fetch(`${url}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body });
  if (!made.ok) throw new Error(await made.text());
  Object.assign(process.env, { ALM_E2E_URL: url, ALM_E2E_VOICES: folder });
  return stop;
}
