// The worker as the desktop app ships it: built into a folder of its own, far from the source, with nothing but the
// packages it names and a plain Node.
import assert from "node:assert/strict";
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { after, describe, it, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { cutOf } from "../../../engines/test/bench.ts";
import { findOnPath } from "../../../engines/process.ts";
import { ownCatalog } from "../../../engines/tools/catalog.ts";
import { Stage } from "../../../engines/cut/stage.ts";
import { drawStill } from "../../../engines/cut/still.ts";
import { filmFromCut } from "../../web/src/film/index.ts";
import type { Asked, Found } from "./bundle-probe.ts";
import { onePicture } from "./one-picture.ts";
import { fakeApi, until } from "./fake-api.ts";

const exec = promisify(execFile);
const from = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const REPO = from("../../../");
const PACKAGES = ["@fugood/whisper.node", "onnxruntime-node", "playwright-core", "webgpu"];
const notOnWindows = process.platform === "win32" && "Windows has no groups, and no scripts to stand in for its programs.";

const root = await realpath(await mkdtemp(join(tmpdir(), "alm-bundle-")));
after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));

async function build(name: string, ...more: string[]): Promise<string> {
  const out = join(root, name);
  await exec(process.execPath, [from("../scripts/bundle.mjs"), "--out", out, ...more]);
  for (const one of PACKAGES) {
    const place = join(out, "node_modules", one);
    await mkdir(dirname(place), { recursive: true });
    await symlink(join(REPO, "engines/node_modules", one), place, "junction");
  }
  return out;
}

const bundle = await build("bundle");
const probed = await build("probed", "--entry", `probe=${from("./bundle-probe.ts")}`);

const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Whether effects are drawn by a graphics card here, asked of the source. */
async function hasGpu(): Promise<boolean> {
  const folder = join(root, "from-source");
  await mkdir(folder);
  return (await onePicture(folder)).isGpu;
}

describe("the worker's bundle", () => {
  it("has everything it needs and none of its source", async () => {
    const files = (await readdir(bundle, { recursive: true, withFileTypes: true })).filter((one) => one.isFile() && !one.parentPath.includes("node_modules")).map((one) => join(one.parentPath, one.name));
    for (const name of ["main.js", "tts-child.js", "stt-child.js", "phonemes-child.js", "postfx-child.js", "adapter-kokoro.js", "adapter-piper-onnx.js", "adapter-os-voice.js", "adapter-mlx-audio.js", "adapter-ace-step.js", "adapter-moss-sfx.js", "adapter-musetalk.js", "runners/alm_protocol.py", "runners/alm_offline.py", "runners/sitecustomize.py", "runners/alm_mlx_audio.py", "runners/alm_ace_step.py", "stage/index.html", "stage/stage.js", "stage/stage.css", "previs/index.html", "previs/previs.js", "licenses/three.txt", "licenses/vgpu.txt", "licenses/vgpu-core.txt", "licenses/vgpu-adapter-node.txt", "licenses/vgpu-wgsl.txt", "tools/catalog.json", "fonts/JetBrainsMono-Regular.ttf", "fonts/JetBrainsMono-OFL.txt"]) {
      assert(files.includes(join(bundle, name)), name);
    }
    assert.deepEqual(files.filter((file) => /\.(ts|tsx|map)$/.test(file)), []);
    const scripts = files.filter((file) => file.endsWith(".js"));
    for (const file of scripts) assert.doesNotMatch(await readFile(file, "utf8"), /registerHooks|(?:from|import|import\()\s*"esbuild"/, file);
    assert.deepEqual(await readFile(join(bundle, "licenses/three.txt")), await readFile(join(REPO, "engines/node_modules/three/LICENSE")));
    const prompts = async (folder: string) => (await readdir(folder, { recursive: true })).filter((name) => name.endsWith(".md")).sort();
    assert.deepEqual(await prompts(join(bundle, "agents")), await prompts(join(REPO, "agents")));
    const { type, dependencies } = JSON.parse(await readFile(join(bundle, "package.json"), "utf8"));
    const engines = JSON.parse(await readFile(join(REPO, "engines/package.json"), "utf8"));
    assert.equal(type, "module");
    assert.deepEqual(dependencies, Object.fromEntries(PACKAGES.map((name) => [name, engines.dependencies[name]])));
  });

  it("goes over its own older files, and never over anybody else's", async () => {
    const out = join(root, "again");
    const again = () => exec(process.execPath, [from("../scripts/bundle.mjs"), "--out", out]);
    await again();
    await writeFile(join(out, "chunk-OLD.js"), "");
    await again();
    assert(!existsSync(join(out, "chunk-OLD.js")));
    assert(existsSync(join(out, ".alm-worker-bundle")));
    const mine = join(root, "mine");
    await mkdir(mine);
    await writeFile(join(mine, "film.txt"), "mine");
    // The name alone could be anybody's.
    await writeFile(join(mine, "package.json"), '{"name":"alm-worker-bundle"}');
    await assert.rejects(exec(process.execPath, [from("../scripts/bundle.mjs"), "--out", mine]), /holds something else/);
    assert.equal(await readFile(join(mine, "film.txt"), "utf8"), "mine");
  });

  it("draws a card, starts its voices and finds its files", async () => {
    const [folder, models] = [join(root, "drawn"), join(root, "models")];
    await mkdir(folder);
    for (const one of ["voices", "onnx"]) await mkdir(join(models, one), { recursive: true });
    await writeFile(join(models, "phonemizer.mjs"), "export const phonemize = async (text, language) => [language, text.toUpperCase()];");
    await writeFile(join(models, "tokenizer.json"), '{"model":{"vocab":{}}}');
    for (const one of ["onnx/model.onnx", "model.bin"]) await writeFile(join(models, one), "not a model");
    const cut = cutOf([{ id: "card", type: "card", template: "title", text: { title: "Nobody looks up" }, frames: 48 }]);
    const ask = async (bundled: string, env: Record<string, string> = {}): Promise<Found> => {
      const { stdout } = await exec(process.execPath, ["probe.js", JSON.stringify({ folder, models, cut } satisfies Asked)], { cwd: bundled, env: { ...process.env, ...env } });
      return JSON.parse(stdout.trim().split("\n").at(-1) ?? "") as Found;
    };
    const found = await ask(probed);
    assert.deepEqual(found.catalog, ownCatalog().map(({ id }) => id));
    assert.deepEqual(await readFile(join(folder, found.font)), await readFile(join(REPO, "engines/fonts/JetBrainsMono-Regular.ttf")));
    assert.equal(found.role, (await readFile(join(REPO, "agents/panel/member.md"), "utf8")).trim());
    assert.equal(found.phonemes, "x ONE TWO");
    // They got as far as reading the model, with the packages next to the bundle.
    assert.match(found.voice, /model\.onnx.*protobuf/is);
    // A model with a pack finds its adapter and ALM's side of it here too. This Python has no mlx-audio in it, and says so.
    assert.match(found.packed, findOnPath("python3") ? /misses something that it needs in its pack/ : /can't start/);
    assert.match(found.ear, /whisper context/);
    // The page in 3D is there too, with three.js in it.
    assert.deepEqual(await readdir(join(folder, "previs")), ["color.mp4"]);
    // So is the process that draws effects. It gets as far on this computer as it does from the source.
    assert.deepEqual([found.effects.path, found.effects.isGpu], [join(folder, "effects", "fixed.png"), await hasGpu()]);
    assert((await readFile(found.effects.path)).length > 500);

    // The same browser draws the same picture from the source, and knows it for the same page.
    const drawn = await readFile(join(folder, "card.png"));
    await using stage = new Stage();
    const target = join(folder, "source.png");
    await drawStill(filmFromCut(cut, [cut]), { width: 640, height: 360, file: "png" }, target, { stage, signal: new AbortController().signal, fetch: () => Promise.reject(new Error("no")) });
    assert(drawn.length > 2_000, "There is something on it.");
    assert.deepEqual(drawn, await readFile(target));
    assert.equal(found.page, await stage.version());

    // Each of the files is the one that is read, and a setting names another.
    const [other, prompts, page] = ["other", "prompts", "page"].map((name) => join(root, name)) as [string, string, string];
    await cp(probed, other, { recursive: true, verbatimSymlinks: true });
    await writeFile(join(other, "tools/catalog.json"), '{"version":1,"entries":[]}');
    await writeFile(join(other, "agents/panel/member.md"), "Bundled.");
    assert.deepEqual(await ask(other).then(({ catalog, role }) => ({ catalog, role })), { catalog: [], role: "Bundled." });
    await mkdir(join(prompts, "panel"), { recursive: true });
    await writeFile(join(prompts, "panel/member.md"), "Mine.");
    await cp(join(other, "stage"), page, { recursive: true });
    await rm(join(other, "stage"), { recursive: true });
    const { role, page: version } = await ask(other, { ALM_AGENTS_DIR: prompts, ALM_STAGE_DIR: page });
    assert.deepEqual({ role, version }, { role: "Mine.", version: found.page });
    await assert.rejects(ask(other), /ENOENT.*stage/s);
    const inSpace = join(root, "in-space");
    await cp(join(other, "previs"), inSpace, { recursive: true });
    await rm(join(other, "previs"), { recursive: true });
    const elsewhere = { ALM_STAGE_DIR: page, ALM_AGENTS_DIR: prompts };
    await assert.rejects(ask(other, elsewhere), /ENOENT.*previs/s);
    await ask(other, { ...elsewhere, ALM_PREVIS_DIR: inSpace });
  });
});

describe("the worker under the app", () => {
  /** A `claude` that never answers, won't stop when asked, and has started something else. Both write down their numbers. */
  async function stubborn(name: string): Promise<{ path: string; pids: () => Promise<number[]> }> {
    const path = join(root, name);
    await mkdir(path);
    const script = `
      const { appendFileSync } = require("node:fs");
      const { spawn } = require("node:child_process");
      const [, file, pids, last] = process.argv;
      process.on("SIGTERM", () => {});
      appendFileSync(pids, process.pid + "\\n");
      if (!last) spawn(process.execPath, [file, pids, "last"], { stdio: "ignore" });
      setInterval(() => {}, 1000);`;
    await writeFile(join(path, "claude.cjs"), script);
    await writeFile(join(path, "claude"), `#!/bin/sh\nexec "${process.execPath}" "${join(path, "claude.cjs")}" "${join(path, "pids")}"\n`);
    await chmod(join(path, "claude"), 0o755);
    return { path, pids: async () => (await readFile(join(path, "pids"), "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number) };
  }

  async function launch(test: TestContext, name: string, { from: folder = bundle, path = "", args = ["--supervised"], env = {} }: { from?: string; path?: string; args?: string[]; env?: Record<string, string> } = {}) {
    const api = await fakeApi();
    const { SystemRoot } = process.env;
    const child: ChildProcess = spawn(process.execPath, ["main.js", ...args], {
      cwd: folder,
      env: { ...(SystemRoot && { SystemRoot }), PATH: path, HOME: root, ALM_SESSION_FILE: api.sessionFile, ALM_WORK_DIR: join(root, name, "work"), ALM_TOOLS_DIR: join(root, name, "tools"), ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const messages: Record<string, unknown>[] = [];
    const said: string[] = [];
    let logs = "";
    createInterface({ input: child.stdout! }).on("line", (line) => {
      said.push(line);
      if (line.startsWith("{")) messages.push(JSON.parse(line));
    });
    child.stderr!.on("data", (chunk: Buffer) => (logs += chunk));
    const closed = once(child, "close").then(([code, signal]) => ({ code, signal }));
    test.after(async () => {
      child.kill("SIGKILL");
      await closed;
      api.close();
    });
    return { api, child, messages, said, logs: () => logs, closed, tell: (message: object) => void child.stdin!.write(`${JSON.stringify(message)}\n`), hello: () => until(() => messages[0], "a hello") };
  }

  it("does nothing before it is told to, and stops when it is told to", async (test) => {
    const claude = notOnWindows ? undefined : await stubborn("quiet");
    const worker = await launch(test, "handshake", { path: claude?.path ?? "" });
    assert.deepEqual(await worker.hello(), { type: "hello", pid: worker.child.pid });
    await sleep(700);
    assert.equal(worker.messages.length, 1);
    assert.equal(worker.logs(), "");
    assert.equal(worker.api.claims.length, 0);
    assert(!existsSync(join(root, "handshake")));
    assert.deepEqual((await claude?.pids()) ?? [], []);

    worker.tell({ type: "start" });
    await until(() => worker.api.claims.length > 0, "a claim");
    const pids = claude ? await until(async () => (await claude.pids()).length === 2 && claude.pids(), "a program and its child") : [];
    worker.tell({ type: "stop" });
    assert.deepEqual(await worker.closed, { code: 0, signal: null }, worker.logs());
    await until(() => !pids.some(isAlive), "everything to be gone", 5_000);
    // Only messages on the output, and the logs next to it.
    for (const line of worker.said) assert(["hello", "group"].includes(JSON.parse(line).type), line);
    assert.match(worker.logs(), /"message":"starting"/);
    assert.match(worker.logs(), /"message":"stopped"/);
  });

  it("takes everything along when the app is gone", { skip: notOnWindows }, async (test) => {
    const claude = await stubborn("orphans");
    const worker = await launch(test, "crash", { path: claude.path, args: [], env: { ALM_SUPERVISED: "1" } });
    await worker.hello();
    worker.tell({ type: "start" });
    const pids = await until(async () => (await claude.pids()).length === 2 && claude.pids(), "a program and its child");
    assert(pids.every(isAlive));
    assert.deepEqual(worker.messages[1], { type: "group", pid: pids[0], state: "started" });
    const since = performance.now();
    // A dead app reads nothing any more either.
    for (const stream of worker.child.stdio) stream?.destroy();
    assert.deepEqual(await worker.closed, { code: 0, signal: null });
    assert(performance.now() - since < 3_000, "It doesn't wait for anybody.");
    await until(() => !pids.some(isAlive), "everything to be gone", 5_000);
  });

  it("takes a voice along when the app is gone, with what the voice started", { skip: notOnWindows }, async (test) => {
    const [voiced, file] = [join(root, "voiced"), join(root, "voice-pids")];
    await cp(bundle, voiced, { recursive: true, verbatimSymlinks: true });
    const license = { spdx: "MIT", url: "https://example.com" };
    const entry = { id: "fake", version: "1", kind: "tts", adapter: "os-voice", name: "Fake", description: "Fake.", recommended: true, codeLicense: license, weightLicense: license, outputRights: "cleared", runtime: "os", hardware: { tiers: ["cpu"] }, platforms: { any: { files: [] } } };
    await writeFile(join(voiced, "tools/catalog.json"), JSON.stringify({ version: 1, entries: [entry] }));
    // Neither ends by itself: not when it is asked, and not when the worker is gone.
    await writeFile(join(voiced, "tts-child.js"), `
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      process.on("disconnect", () => {});
      const helper = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
      writeFileSync(${JSON.stringify(file)}, process.pid + " " + helper.pid);
      process.send({ type: "ready" });
      setInterval(() => {}, 1000);`);
    let pids: number[] = [];
    // Before anything waits for the worker's output, which a voice that is left would hold open.
    test.after(() => pids.filter(isAlive).forEach((pid) => process.kill(pid, "SIGKILL")));
    const worker = await launch(test, "voice", { from: voiced });
    await worker.hello();
    worker.tell({ type: "start" });
    pids = await until(async () => {
      const found = (await readFile(file, "utf8").catch(() => "")).split(" ").map(Number);
      return found.length === 2 && found;
    }, "a voice and its helper");
    assert(pids.every(isAlive));
    await until(() => worker.messages.some(({ type, pid, state }) => type === "group" && pid === pids[0] && state === "started"), "the voice's group");
    for (const stream of worker.child.stdio) stream?.destroy();
    assert.deepEqual(await worker.closed, { code: 0, signal: null });
    await until(() => !pids.some(isAlive), "everything to be gone", 5_000);
  });

  /** Its input breaks, instead of closing, once `now` is called. */
  async function brokenInput(name: string): Promise<{ env: Record<string, string>; now: () => Promise<void> }> {
    const [script, sign] = [join(root, `${name}.mjs`), join(root, `${name}.now`)];
    await writeFile(script, `
      import { existsSync } from "node:fs";
      if (process.argv.includes("--supervised")) {
        const look = setInterval(() => {
          if (!existsSync(${JSON.stringify(sign)})) return;
          clearInterval(look);
          process.stdin.destroy(Object.assign(new Error("read EIO"), { code: "EIO" }));
        }, 20);
        look.unref();
      }`);
    return { env: { NODE_OPTIONS: `--import=${pathToFileURL(script).href}` }, now: () => writeFile(sign, "") };
  }

  it("takes everything along when its input breaks", { skip: notOnWindows }, async (test) => {
    const [claude, input] = [await stubborn("broken"), await brokenInput("breaks")];
    const worker = await launch(test, "broken-work", { path: claude.path, env: input.env });
    await worker.hello();
    worker.tell({ type: "start" });
    const pids = await until(async () => (await claude.pids()).length === 2 && claude.pids(), "a program and its child");
    test.after(() => pids.filter(isAlive).forEach((pid) => process.kill(pid, "SIGKILL")));
    await input.now();
    assert.deepEqual(await worker.closed, { code: 0, signal: null }, worker.logs());
    assert.doesNotMatch(worker.logs(), /EIO/);
    await until(() => !pids.some(isAlive), "everything to be gone", 5_000);
  });

  it("says when a group is over, with what its first program left behind", { skip: notOnWindows }, async (test) => {
    const path = join(root, "leaves");
    await mkdir(path);
    // It ends at once. What it started doesn't mind being asked to stop, so it takes the worker two seconds more.
    await writeFile(join(path, "claude"), `#!/bin/sh\ntrap '' TERM\n/bin/sleep 60 </dev/null >/dev/null 2>&1 &\necho $! > "${join(path, "pid")}"\n`);
    await chmod(join(path, "claude"), 0o755);
    const worker = await launch(test, "group", { path });
    await worker.hello();
    worker.tell({ type: "start" });
    const left = await until(async () => Number(await readFile(join(path, "pid"), "utf8").catch(() => 0)), "what it left behind");
    await sleep(700);
    assert(isAlive(left));
    assert.deepEqual(worker.messages.slice(1).map(({ state }) => state), ["started"]);
    await until(() => worker.messages.length === 3, "the group's end", 10_000);
    assert(!isAlive(left));
    assert.deepEqual(worker.messages[2], { ...worker.messages[1], state: "stopped" });
    worker.tell({ type: "stop" });
    assert.equal((await worker.closed).code, 0);
  });

  for (const how of ["closes", "breaks"]) it(`finishes what is running after a stop, also when its input then ${how}`, async (test) => {
    const input = await brokenInput(`drain-${how}`);
    const worker = await launch(test, `drain-${how}-work`, { env: input.env });
    // The end of this job can't be reported yet, so it is still running.
    worker.api.state.refuseEndings = true;
    const id = worker.api.add("derive");
    await worker.hello();
    worker.tell({ type: "start" });
    await until(() => worker.logs().includes('"message":"failed"'), "the job's end");
    worker.tell({ type: "stop" });
    if (how === "closes") worker.child.stdin!.end();
    else {
      await until(() => worker.logs().includes('"message":"finishing what is running"'), "the stop");
      await input.now();
    }
    await sleep(700);
    assert.equal(worker.child.exitCode, null);
    worker.api.state.refuseEndings = false;
    assert.deepEqual(await worker.closed, { code: 0, signal: null }, worker.logs());
    assert(worker.api.reports.some((report) => report.id === id && report.status === "failed"));
  });

  for (const [what, last] of [["its input closes", undefined], ["it is told to stop", { type: "stop" }]] as const) {
    it(`leaves without having done anything when ${what} before the start`, async (test) => {
      const worker = await launch(test, `early-${last ? "stop" : "end"}`);
      await worker.hello();
      if (last) worker.tell(last);
      else worker.child.stdin!.end();
      assert.deepEqual(await worker.closed, { code: 0, signal: null });
      assert.deepEqual([worker.messages.length, worker.api.claims.length, worker.logs()], [1, 0, ""]);
    });
  }

  it("takes no job and starts nothing when it is told to stop while it gets ready", async (test) => {
    const claude = notOnWindows ? undefined : await stubborn("hasty");
    const worker = await launch(test, "hasty-work", { path: claude?.path ?? "" });
    worker.api.add("derive");
    await worker.hello();
    worker.child.stdin!.write('{"type":"start"}\n{"type":"stop"}\n');
    assert.deepEqual(await worker.closed, { code: 0, signal: null }, worker.logs());
    assert.match(worker.logs(), /"message":"stopped"/);
    assert.doesNotMatch(worker.logs(), /"message":"ready"/);
    assert.deepEqual([worker.messages.length, worker.api.claims.length, (await claude?.pids()) ?? []], [1, 0, []]);
  });

  it("logs to its output and has no messages when nobody asks for them", { skip: notOnWindows }, async (test) => {
    const worker = await launch(test, "alone", { args: [] });
    worker.child.stdin!.end();
    await until(() => worker.said.some((line) => line.includes('"message":"ready"')), "the worker to be ready");
    worker.child.kill("SIGTERM");
    assert.deepEqual(await worker.closed, { code: 0, signal: null });
    assert(worker.messages.every(({ type, message }) => message && !["hello", "group"].includes(String(type))));
    assert.equal(worker.logs(), "");
  });
});
