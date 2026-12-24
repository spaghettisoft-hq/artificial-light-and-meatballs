#!/usr/bin/env node
// The real worker with a provider that costs nothing. Run it with the dev stack:
//   ALM_FAKE_SECONDS=12 node scripts/dev-stack.mjs --worker apps/worker/test/fake-worker.ts
import "../src/resolve.ts";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { main } = await import("../src/start.ts");
const { byName } = await import("../src/providers/index.ts");
const { fakeProvider } = await import("./fake-provider.ts");

const folder = process.env.ALM_FAKE_FOLDER ?? join(tmpdir(), `alm-fake-provider-${process.pid}`);

/** `[dies sent]` in a prompt stops the whole worker right after the provider got the job, once. */
function dieAt(moment: string, prompt: string): void {
  const mark = join(folder, "..", `${prompt.replace(/\W+/g, "-").slice(0, 80)}.dead`);
  if (!prompt.includes(`[dies ${moment}]`) || existsSync(mark)) return;
  mkdirSync(join(folder, ".."), { recursive: true });
  writeFileSync(mark, "");
  process.kill(process.pid, "SIGKILL");
}

/** Each name is a provider of its own, for work that must not wait in one line. */
const names = (process.env.ALM_FAKE_NAMES ?? "higgsfield").split(",");
const seconds = Number(process.env.ALM_FAKE_SECONDS ?? 10);
await main(byName(names.map((name) => fakeProvider({ name, folder, seconds, at: dieAt }))));
