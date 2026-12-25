// What the director asks for in Settings, through the real API, the real installer and a file server on this computer.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Listener } from "../../../engines/voice/listener.ts";
import type { JobContext } from "../src/job.ts";
import { hearTake } from "../src/shoot/judge.ts";
import { installWanted } from "../src/tools-installer.ts";
import { until } from "./fake-api.ts";
import "./quiet.ts";
import { openStudio } from "./studio.ts";

const root = await mkdtemp(join(tmpdir(), "alm-installer-"));
const folder = join(root, "tools with a space");
await mkdir(folder);
// The API and the engines both look here from now on, and never in the tools of whoever runs this.
process.env.ALM_TOOLS_DIR = folder;
const { http, api } = await openStudio(undefined, "voice=0,transcribe=0");

const model = Buffer.from(Array.from({ length: 300_000 }, (_, n) => (n * 7919) % 251));
const sha256 = createHash("sha256").update(model).digest("hex");
const asked: string[] = [];
/** How many bytes come before the server waits for `goOn`. */
let holdAt: number | undefined;
let isMissing = false;
let held: (() => void)[] = [];
const goOn = (): void => {
  holdAt = undefined;
  for (const go of held.splice(0)) go();
};
const files = createServer((request, response: ServerResponse) => {
  asked.push(`${request.url} ${request.headers.range ?? "all"}`);
  if (isMissing) return void response.writeHead(404).end();
  const from = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? "")?.[1] ?? 0);
  response.writeHead(from > 0 ? 206 : 200, { "content-length": model.length - from, ...(from > 0 && { "content-range": `bytes ${from}-${model.length - 1}/${model.length}` }) });
  if (holdAt === undefined) return void response.end(model.subarray(from));
  const stop = holdAt;
  response.write(model.subarray(from, stop));
  held.push(() => response.end(model.subarray(stop)));
});
await new Promise<void>((done) => files.listen(0, "127.0.0.1", done));
const address = `http://127.0.0.1:${(files.address() as AddressInfo).port}/model.bin`;
const mine = (id: string) => ({ kind: "stt", adapter: "whisper", id, version: "1", name: `Model ${id}`, files: [{ path: "model.bin", url: address, sha256, bytes: model.length }] });
await writeFile(join(folder, "custom-models.json"), JSON.stringify({ version: 1, models: ["one", "two", "three", "four"].map(mine) }));

let worker: { stop: () => Promise<void> } | undefined;
function startInstaller(): void {
  const stopping = new AbortController();
  const done = installWanted({ http, signal: stopping.signal, busyMs: 20, idleMs: 20, tellMs: 10 });
  worker = { stop: () => (stopping.abort(), done) };
}
afterEach(async () => {
  goOn();
  await worker?.stop();
  worker = undefined;
  isMissing = false;
  await ask("/cancel", {});
});
after(async () => {
  files.closeAllConnections();
  files.close();
  await rm(root, { recursive: true, force: true });
});

type Entry = { id: string; status: string; installed: boolean; doneBytes?: number; totalBytes?: number; error?: string };
/** As the director's own page asks, with no agent's name. */
async function ask(what: string, body?: object): Promise<{ wanted: string[]; entries: Entry[] }> {
  const response = await fetch(`${api}/api/tools${what}`, body ? { method: "POST", headers: { "x-alm": "1", "content-type": "application/json" }, body: JSON.stringify(body) } : {});
  assert(response.ok, `${response.status}`);
  return (await response.json()) as { wanted: string[]; entries: Entry[] };
}
const entry = async (id: string): Promise<Entry> => (await ask("")).entries.find((one) => one.id === id)!;
const shows = (id: string, status: string) =>
  until(async () => {
    const now = await entry(id);
    return now.status === status && now;
  }, `${id} to be ${status}`, 20_000);
const partOf = (id: string): string => join(folder, ".downloads", `${id}@1-${sha256}.part`);
const lockOf = (id: string): string => join(folder, ".downloads", `${id}@1.lock`);

it("installs what he asked for and nothing else, and says how far it is", async () => {
  startInstaller();
  await sleep(200);
  assert.deepEqual([asked, await readdir(folder)], [[], ["custom-models.json"]], "Nobody asked for anything.");

  holdAt = 120_000;
  await ask("/install", { ids: ["one"] });
  const half = await until(async () => {
    const now = await entry("one");
    return now.status === "downloading" && (now.doneBytes ?? 0) > 0 && now;
  }, "some of it to come");
  assert(half.doneBytes! <= 120_000 && half.totalBytes === model.length && !half.installed);
  goOn();
  assert.equal((await shows("one", "installed")).installed, true);

  const home = join(folder, "one/1");
  assert.deepEqual(await readFile(join(home, "model.bin")), model);
  const receipt = JSON.parse(await readFile(join(home, "receipt.json"), "utf8"));
  assert.deepEqual([receipt.version, receipt.from, receipt.files], [1, [sha256], [{ path: "model.bin", bytes: model.length }]]);
  await until(async () => (await ask("")).wanted.length === 0, "the line to be empty");
  assert.deepEqual(asked, ["/model.bin all"]);
  assert(!existsSync(join(folder, "two")));
});

it("stops when he cancels, keeps what has come, and goes on from there", async () => {
  startInstaller();
  asked.length = 0;
  holdAt = 100_000;
  // The second one waits for its turn, and gets it when the first is cancelled.
  await ask("/install", { ids: ["two", "three"] });
  await until(async () => ((await entry("two")).doneBytes ?? 0) > 0, "some of it to come");
  assert.equal((await entry("three")).status, "queued");
  await ask("/cancel", { id: "two" });
  await until(async () => ((await entry("three")).doneBytes ?? 0) > 0, "the next one to begin");
  assert.equal((await entry("two")).status, "idle");
  assert(!existsSync(lockOf("two")) && !existsSync(join(folder, "two")), "Nothing of it looks installed.");
  const { size } = await stat(partOf("two"));
  assert(size > 0 && size <= 100_000);
  goOn();
  await shows("three", "installed");

  await ask("/install", { ids: ["two"] });
  await shows("two", "installed");
  assert.equal(asked.at(-1), `/model.bin bytes=${size}-`);
  assert.deepEqual(await readFile(join(folder, "two/1/model.bin")), model);
});

it("says what went wrong, and only tries again when he does", async () => {
  startInstaller();
  isMissing = true;
  asked.length = 0;
  await ask("/install", { ids: ["four"] });
  const { error } = await shows("four", "error");
  assert.match(error ?? "", /^Model four didn't download\. 127\.0\.0\.1.* answered with 404\.$/);
  await sleep(200);
  assert.equal(asked.length, 1);
  isMissing = false;

  // The worker stops halfway. The next one finishes it, and nobody has to ask again.
  holdAt = 50_000;
  await ask("/install", { ids: ["four"] });
  await until(async () => ((await entry("four")).doneBytes ?? 0) > 0, "some of it to come");
  await worker?.stop();
  assert(existsSync(partOf("four")) && !existsSync(lockOf("four")));
  assert.deepEqual((await ask("")).wanted, ["four"]);
  goOn();
  startInstaller();
  await shows("four", "installed");
});

it("doesn't take the sound out of a take when nobody can listen to it", { skip: process.platform === "win32" && "The stand-in for FFmpeg is a shell script." }, async () => {
  const programs = join(root, "programs");
  const ran = join(root, "ran");
  await mkdir(programs);
  await writeFile(join(programs, "ffmpeg"), `#!/bin/sh\necho x >> '${ran}'\n`);
  await chmod(join(programs, "ffmpeg"), 0o755);
  process.env.ALM_FFMPEG_DIR = programs;
  try {
    const { signal } = new AbortController();
    const hear = (listener: Pick<Listener, "status" | "hear">) => hearTake({ listener: listener as JobContext["listener"], signal }, "t1", "take.mp4");
    for (const choice of [{ preset: "skip" }, { stt: "recommended" }]) {
      await ask("/choice", choice);
      const listener = new Listener();
      assert.equal(await hear(listener), undefined);
      await listener.close();
      assert(!existsSync(ran), `FFmpeg ran with ${JSON.stringify(choice)}.`);
    }
    assert.equal(await hear({ status: async () => ({ state: "ready" }), hear: async () => " Over. " }), "Over.");
    assert.equal(await readFile(ran, "utf8"), "x\n");
  } finally {
    delete process.env.ALM_FFMPEG_DIR;
  }
});
