// The engine for sound with a stand-in for every model, so nothing here is downloaded: the catalog, the adapters, the program that runs a
// model, and what happens when that crashes, hangs, or runs out of memory.
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadAdapter } from "../audio/adapters.ts";
import { AudioEngine, type AudioRequest } from "../audio/engine.ts";
import { readAll } from "../audio/level.ts";
import { findPack } from "../audio/packs.ts";
import { ProgramFailed } from "../audio/program.ts";
import { clearScratch } from "../audio/scratch.ts";
import { beatsIn } from "../audio/tempo.ts";
import { measureLoudness } from "../cut/loudness.ts";
import { run } from "../tool.ts";
import { isModel, loadCatalog, ownCatalog, readCurated } from "../tools/catalog.ts";
import { install } from "../tools/install.ts";
import { choose } from "../tools/select.ts";
import { ttsAdapter } from "../voice/adapter.ts";
import { chosenVoice } from "../voice/model.ts";
import { loudnessOf } from "../voice/sound.ts";
import { Speaker } from "../voice/speaker.ts";
import { scratch } from "./helpers.ts";

const root = await scratch();
const RUNNER = fileURLToPath(new URL("./fake-runner.mjs", import.meta.url));
let count = 0;
let folder = "";
let log = "";
beforeEach(async () => {
  folder = join(root, `tools ${count++}`);
  log = join(folder, "log");
  await mkdir(folder);
});

/** A pack whose program is the stand-in. */
async function pack(adapter: string): Promise<void> {
  const home = join(folder, "packs", adapter);
  await mkdir(home, { recursive: true });
  await writeFile(join(home, "pack.json"), JSON.stringify({ version: 1, command: [process.execPath, RUNNER, "--log", log] }));
}
/** A model of somebody's own, which is one entry and a file. */
async function model(kind: string, adapter: string, more: object = {}): Promise<void> {
  const weights = join(folder, "weights");
  await writeFile(weights, `${kind} by ${adapter}`);
  const entry = { id: `my-${kind.replace("_", "-")}`, version: "1", kind, adapter, name: "Stand-in", files: [{ path: "config.json", file: weights }], outputRights: "cleared", ...more };
  await writeFile(join(folder, "custom-models.json"), JSON.stringify({ version: 1, models: [entry] }));
  const mine = (await loadCatalog({ folder })).entries.find((one) => one.custom);
  assert(mine, JSON.stringify((await loadCatalog({ folder })).problems));
  await install(mine, { folder, freeBytes: async () => 1e12 });
  await choose({ [kind]: mine.id }, { folder });
  await pack(adapter);
}
const engine = (): AudioEngine => {
  const one = new AudioEngine({ where: { folder } });
  after(() => one.close());
  return one;
};
const asked = async (): Promise<Record<string, unknown>[]> => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
async function jobFolder(): Promise<string> {
  const place = join(folder, `job ${count++}`);
  await mkdir(place);
  return place;
}
const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const GUIDANCE = { guidance: { type: "number", title: "Closeness", minimum: 1, maximum: 9, default: 3 }, bpm: { type: "integer", title: "Beats a minute", minimum: 40, maximum: 220 }, durationTarget: { type: "number", title: "Length", minimum: 1, maximum: 30, default: 2 }, seed: { type: "integer", title: "Seed", minimum: 0 } };

describe("the engine for sound", () => {
  it("makes music with the model that is chosen, at one loudness, and says what made it", async () => {
    await model("music", "ace-step", { controls: GUIDANCE });
    const audio = engine();
    const said: string[] = [];
    const { path, provenance } = await audio.run({ does: "music", prompt: "A march", controls: { bpm: 100, durationTarget: 12, seed: 5 } }, await jobFolder(), { progress: (_, message) => void (message && said.push(message)) });
    const { modelHash, ...rest } = provenance;
    assert.deepEqual(rest, { modelId: "my-music", adapter: "ace-step", rights: "cleared", seed: 5, durationMs: 12_000 });
    assert.match(modelHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(said, ["Loading Stand-in", "Halfway"]);
    // What nobody touched has what the model starts with.
    const all = await asked();
    assert.deepEqual(all.map(({ op }) => op).filter(Boolean), ["probe", "load", "run"]);
    assert.deepEqual(all.at(-1)?.request, { prompt: "A march", guidance: 3, durationTarget: 12, bpm: 100, seed: 5 });
    // It gets no key of anybody's, and is told to fetch nothing.
    assert.deepEqual([all[0]?.env, all[0]?.offline], [[], "1"]);
    const { lufs, peakDb } = await measureLoudness(await readAll(path));
    assert(lufs <= -15.5 && peakDb <= -1, `${lufs} LUFS with a peak of ${peakDb} dB`);
    assert(Math.abs((await beatsIn(path)).bpm - 100) < 1);

    // The same model stays loaded for the next one, and goes when it is told to.
    await audio.run({ does: "music", prompt: "Another" }, await jobFolder());
    assert.equal((await asked()).filter(({ op }) => op === "load").length, 1);
    const pid = Number(all[0]?.started);
    assert(isAlive(pid));
    await audio.close();
    assert(!isAlive(pid));
  });

  it("brings a sound to -16 LUFS without touching what is quiet in it", async () => {
    await model("sfx_text", "moss-sfx");
    const { path } = await engine().run({ does: "sfx_text", prompt: "A whisper and a shout" }, await jobFolder());
    const sound = await readAll(path);
    const { lufs } = await measureLoudness(sound);
    assert(Math.abs(lufs + 16) < 0.6, `${lufs} LUFS`);
    const level = (part: Float32Array) => 10 * Math.log10(part.reduce((sum, one) => sum + one ** 2, 0) / part.length);
    const half = sound.length / 2;
    const apart = level(sound.subarray(half + 4_800, half * 2 - 4_800)) - level(sound.subarray(4_800, half - 4_800));
    assert(Math.abs(apart - 20) < 1, `They were 20 dB apart, and now it is ${apart}.`);
  });

  it("refuses what the model can't do before anything starts", async () => {
    await model("music", "ace-step", { controls: GUIDANCE });
    const audio = engine();
    const wrong: [Partial<AudioRequest>, RegExp][] = [
      [{ controls: { bpm: 400 } }, /Beats a minute: It goes from 40 to 220/],
      [{ controls: { swing: 1 } }, /no control called swing/],
      [{ controls: { referenceAudio: "/a.wav" } }, /agreed to it/],
      [{ controls: { referenceAudio: "/a.wav" }, consentVerified: false }, /agreed to it/],
      [{ controls: { referenceAudio: "/a.wav" }, consentVerified: true }, /no control called referenceAudio/],
      [{ modelId: "kokoro-82m" }, /no music model called kokoro-82m/],
    ];
    for (const [more, why] of wrong) await assert.rejects(audio.run({ does: "music", prompt: "x", ...more }, folder), why);
    await assert.rejects(readFile(log), { code: "ENOENT" }, "Nothing was started.");
  });

  it("says what is missing, and gets nothing by itself", async () => {
    const audio = engine();
    const on = (machine: object) => new AudioEngine({ where: { folder, platform: "linux-x64", machine: { isApple: false, ...machine } } });
    assert.match(JSON.stringify(await on({}).status("music")), /none fits it/);
    assert.match(JSON.stringify(await on({ vramGb: 8 }).status("music")), /ACE-Step isn't installed/);
    await model("music", "ace-step");
    await writeFile(join(folder, "packs/ace-step/pack.json"), "{}");
    const status = await audio.status("music");
    assert(status.state === "missing");
    assert.match(status.message, /needs a pack that ALM doesn't bring along\. Say where yours is in packs\/ace-step\/pack\.json/);
    await assert.rejects(audio.run({ does: "music", prompt: "x" }, folder), { name: "ModelMissing" });
    await choose({ music: "none" }, { folder });
    assert.equal((await audio.status("music")).state, "off");
  });

  it("finds a pack only in a folder of its own, with a program that may start", async () => {
    await pack("mlx-audio");
    assert(findPack("mlx-audio", folder));
    await mkdir(join(folder, "outside"));
    const text = await readFile(join(folder, "packs/mlx-audio/pack.json"), "utf8");
    await writeFile(join(folder, "outside/pack.json"), text);
    for (const odd of ["", ".", "../outside", "mlx-audio/", "MLX-audio", "mlx--audio", "mlx_audio", "a".repeat(41)]) assert.equal(findPack(odd, folder), undefined, odd);
    await writeFile(join(folder, "notes"), "This is no program.");
    await writeFile(join(folder, "packs/mlx-audio/pack.json"), JSON.stringify({ version: 1, python: join(folder, "notes") }));
    if (process.platform !== "win32") assert.equal(findPack("mlx-audio", folder), undefined);
  });

  it("goes on after a model that crashes, runs out of memory or talks nonsense", async () => {
    await model("music", "ace-step");
    const audio = engine();
    const wrong: [string, string, RegExp][] = [["crash", "crashed", /stopped by itself/], ["memory", "outOfMemory", /memory ran out/], ["full", "outOfMemory", /ran out of memory/], ["garble", "protocol", /can't read/], ["outside", "protocol", /didn't say where/], ["linked", "protocol", /didn't say where/], ["leaky", "failed", /couldn't do that \(ValueError\)/]];
    for (const [prompt, code, message] of wrong) {
      const failed = await audio.run({ does: "music", prompt }, await jobFolder()).then(() => undefined, (error: unknown) => error);
      assert(failed instanceof ProgramFailed, prompt);
      assert.deepEqual([failed.code, message.test(failed.message)], [code, true], failed.message);
      // Nothing of what it printed gets into a job: no folder, and none of the director's words.
      assert.doesNotMatch(failed.message, /somebody|secret|\/|Traceback|CUDA|crash|leaky/);
      assert((await audio.run({ does: "music", prompt: "fine" }, await jobFolder())).path, `After ${prompt} it goes on.`);
    }
  });

  it("leaves out a seed that nobody can use again", async () => {
    await model("music", "ace-step");
    const { provenance } = await engine().run({ does: "music", prompt: "unsure" }, await jobFolder());
    assert.equal("seed" in provenance, false);
  });

  it("gives a program a folder for small files that goes with it, also when it crashes", async () => {
    await model("music", "ace-step");
    const audio = engine();
    await audio.run({ does: "music", prompt: "fine" }, await jobFolder());
    const places = async () => (await asked()).flatMap(({ scratch: place }) => (typeof place === "string" ? [place] : []));
    const [first = ""] = await places();
    assert.match(first, new RegExp(`alm-pack-${process.pid}-`));
    assert((await stat(first)).isDirectory());
    await assert.rejects(audio.run({ does: "music", prompt: "crash" }, await jobFolder()));
    await assert.rejects(stat(first), { code: "ENOENT" });
    // One that a worker left when it was ended without a word goes when the next one starts. Nobody has this number.
    const [left, own] = [join(tmpdir(), "alm-pack-99999999-left"), join(tmpdir(), `alm-pack-${process.pid}-own`)];
    await Promise.all([left, own].map((place) => mkdir(place, { recursive: true })));
    await clearScratch();
    await assert.rejects(stat(left), { code: "ENOENT" });
    await rm(own, { recursive: true });
  });

  it("ends a model that hangs, with what it started, once its job is cancelled", { skip: process.platform === "win32" && "Windows has no groups." }, async () => {
    await model("music", "ace-step");
    const audio = engine();
    const started = performance.now();
    await assert.rejects(audio.run({ does: "music", prompt: "hang" }, await jobFolder(), { signal: AbortSignal.timeout(700) }), { name: "TimeoutError" });
    assert(performance.now() - started < 5_000);
    const pids = (await asked()).flatMap(({ pids: both }) => (both as number[] | undefined) ?? []);
    assert.equal(pids.length, 2);
    for (const end = performance.now() + 5_000; pids.some(isAlive); await sleep(20)) assert(performance.now() < end, "Something is left.");
    assert((await asked()).some(({ op }) => op === "cancel"), "It was told first.");
    assert((await audio.run({ does: "music", prompt: "fine" }, await jobFolder())).path);
  });

  it("lets go of a model that nobody has used for a while", async () => {
    await model("music", "ace-step");
    const audio = new AudioEngine({ where: { folder }, idleMs: 50 });
    after(() => audio.close());
    await audio.run({ does: "music", prompt: "x" }, await jobFolder());
    const pid = Number((await asked())[0]?.started);
    for (const end = performance.now() + 5_000; isAlive(pid); await sleep(20)) assert(performance.now() < end, "It is still there.");
  });
});

describe("a voice that runs with a pack", () => {
  const speaker = (): Speaker => {
    const one = new Speaker(new URL("../voice/child.ts", import.meta.url), () => chosenVoice({ folder }));
    after(() => one.close());
    return one;
  };
  const controls = { emotion: { type: "string", title: "Emotion", enum: ["sad"] }, referenceAudio: { type: "string", title: "Sounds like", format: "asset" } };

  it("gets the whole line and all of its direction, and is warmed up in its own first voice", async () => {
    await model("tts", "mlx-audio", { voices: { ann: "Ann", "ben-2": "Ben" }, controls });
    const one = speaker();
    assert.deepEqual(await one.about(), { voices: ["ann", "ben-2"], controls });
    const text = `${"I waited. You never came. ".repeat(20)}Why?`;
    const { samples, rate, provenance, seed, outputRights } = await one.speak({ text, voice: "ben-2", speed: 1, emotion: "sad", stylePrompt: "close to tears", seed: 9, tags: ["sigh"], controls: { guidance: 2 } });
    const runs = (await asked()).filter(({ op }) => op === "run").map(({ request }) => request);
    assert.deepEqual(runs, [
      { text: "Ready.", voice: "Ann", speed: 1 },
      { text, voice: "Ben", speed: 1, emotion: "sad", stylePrompt: "close to tears", seed: 9, tags: ["sigh"], controls: { guidance: 2 } },
    ]);
    assert.equal(outputRights, "cleared");
    assert.equal(seed, 9);
    assert.deepEqual([provenance?.modelId, provenance?.adapter, provenance?.seed, provenance?.durationMs], ["my-tts", "mlx-audio", 9, Math.round((samples.length * 1000) / rate)]);
    assert(Math.abs(loudnessOf({ samples, rate }) + 16) < 0.3);
  });

  it("copies somebody only with a yes, and never sees that there was a question", async () => {
    await model("tts", "mlx-audio", { controls });
    const plan = await chosenVoice({ folder });
    assert(plan.state === "ready");
    const adapter = await ttsAdapter(plan.plan);
    after(() => adapter.close());
    await adapter.load(plan.plan.folder);
    const line = { text: "Hello.", voice: "", speed: 1, referenceAudio: "/ann.wav" };
    await assert.rejects(adapter.speak(line), { name: "NoConsent" });
    // Among the controls it is still somebody's voice.
    await assert.rejects(adapter.speak({ text: "Hello.", voice: "", speed: 1, controls: { referenceAudio: "/ann.wav" } }), { name: "NoConsent" });
    await adapter.speak({ ...line, consentVerified: true });
    assert.deepEqual((await asked()).filter(({ op }) => op === "run").map(({ request }) => request), [{ text: "Hello.", speed: 1, referenceAudio: "/ann.wav" }]);
  });

  it("speaks again after its model crashed, without anybody closing it", async () => {
    await model("tts", "mlx-audio");
    const one = speaker();
    const line = (text: string) => ({ text, voice: "", speed: 1 });
    for (const [text, code] of [["crash", "crashed"], ["memory", "outOfMemory"], ["garble", "protocol"]] as const) {
      await assert.rejects(one.speak(line(text)), { name: "ProgramFailed", code }, text);
      assert((await one.speak(line("Back again."))).samples.length > 0, `After ${text} it goes on.`);
    }
    const all = await asked();
    assert.equal(all.filter(({ started }) => started).length, 4);
    assert.equal(all.filter(({ op }) => op === "load").length, 4);
  });

  it("takes its program along when it is closed or crashes", { skip: process.platform === "win32" && "Windows has no groups." }, async () => {
    await model("tts", "mlx-audio");
    const one = speaker();
    const line = (text: string) => ({ text, voice: "", speed: 1 });
    await assert.rejects(one.speak(line("crash")), /stopped by itself/);
    await one.close();
    await one.speak(line("Back again."));
    const pids = (await asked()).flatMap(({ started }) => (typeof started === "number" ? [started] : []));
    assert.equal(pids.length, 2);
    await one.close();
    for (const end = performance.now() + 5_000; pids.some(isAlive); await sleep(20)) assert(performance.now() < end, "Something is left.");
  });
});

describe("what is new", () => {
  it("takes one entry for a model, and one file for a way to run models that nobody has seen", async () => {
    // One adapter module in the folder where adapters are. Nothing lists it.
    const adapters = join(folder, "adapters");
    await mkdir(adapters);
    await writeFile(join(adapters, "theremin.ts"), 'export const adapter = { does: ["music"], script: "alm_theremin.py" };\n');
    // One entry in the catalog. It says nothing about the adapter except its name, and brings a control that no page knows.
    const terms = { spdx: "MIT", url: "https://example.com" };
    const entry = { id: "ghost", version: "1", kind: "music", adapter: "theremin", name: "Ghost", description: "Wails.", recommended: true, codeLicense: terms, weightLicense: terms, outputRights: "cleared", runtime: "cli", hardware: { tiers: ["cpu"] }, controls: { wobble: { type: "number", title: "Wobble", minimum: 0, maximum: 1, default: 0.5 } }, platforms: { any: { files: [] } } };
    const [ghost] = readCurated({ version: 1, entries: [entry] }, undefined);
    assert(ghost && isModel(ghost));
    await pack("theremin");
    const audio = new AudioEngine({ where: { folder, own: [ghost] }, find: (name) => pathToFileURL(join(adapters, `${name}.ts`)) });
    after(() => audio.close());
    const { provenance } = await audio.run({ does: "music", prompt: "Woo", controls: {} }, await jobFolder());
    assert.deepEqual([provenance.modelId, provenance.adapter], ["ghost", "theremin"]);
    assert.deepEqual((await asked()).at(-1)?.request, { prompt: "Woo", wobble: 0.5 });
  });

  it("has an adapter for every model in the catalog, and a program for each that needs a pack", async () => {
    for (const platform of ["win-x64", "mac-arm64", "mac-x64", "linux-x64"] as const) {
      for (const entry of ownCatalog(platform)) {
        // Those that listen run in a process of their own.
        if (!isModel(entry) || entry.kind === "stt") continue;
        const adapter = await loadAdapter(entry.adapter);
        assert((adapter.does as readonly string[]).includes(entry.kind), entry.id);
        if ("script" in adapter) assert(await readFile(new URL(`../audio/runners/${adapter.script}`, import.meta.url)), entry.id);
      }
    }
    for (const odd of ["nobody", "../adapters", "Kokoro", ""]) await assert.rejects(loadAdapter(odd), { name: "ToolsError" });
  });
});

describe("ALM's own side of a pack", async () => {
  const python = await run("python3", ["--version"]).then(() => "python3", () => undefined);
  const skip = !python && "This computer has no Python.";

  it("speaks the protocol, and lets nothing that a library prints get between its answers", { skip }, async () => {
    const script = `
import sys; sys.path.insert(0, sys.argv[1])
from alm_protocol import serve, TooLong
def load(folder): print("loading", folder); return folder
def work(model, ask, tell):
    text = ask["request"]["prompt"]
    if text == "long": raise TooLong()
    if text == "full": raise RuntimeError("CUDA out of memory. Tried to allocate")
    if text == "bad": raise ValueError("no")
    if text == "missing": import nobody_has_this
    print("{ noise"); tell(0.5, "Half"); return {"path": ask["out"]}
serve(load, work)`;
    const asks = [{ id: 0, op: "run", request: { prompt: "early" }, out: "x" }, { id: 1, op: "probe" }, { id: 2, op: "load", model: "/m" }, ...["long", "full", "bad", "missing", "fine"].map((prompt, index) => ({ id: 3 + index, op: "run", request: { prompt }, out: "/x.wav" })), { id: 8, op: "unload" }];
    const out = await run("python3", ["-B", "-c", script, fileURLToPath(new URL("../audio/runners", import.meta.url))], { feed: (write) => write(Buffer.from(asks.map((ask) => `${JSON.stringify(ask)}\n`).join(""))) });
    const answers = out.toString().trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(answers.map(({ id, ok, code, progress, result }) => ({ id, ...(ok !== undefined && { ok }), ...(code && { code }), ...(progress && { progress }), ...(result && { result }) })), [
      { id: 0, ok: false, code: "failed" }, { id: 1, ok: true, result: { protocol: 1 } }, { id: 2, ok: true, result: {} }, { id: 3, ok: false, code: "tooLong" }, { id: 4, ok: false, code: "outOfMemory" },
      { id: 5, ok: false, code: "failed" }, { id: 6, ok: false, code: "missing" }, { id: 7, progress: 0.5 }, { id: 7, ok: true, result: { path: "/x.wav" } }, { id: 8, ok: true, result: {} },
    ]);
    // Only the kind of an error leaves it, and nothing that was in it.
    assert.deepEqual(answers.flatMap(({ error }) => error ?? []), ["RuntimeError", "TooLong", "RuntimeError", "ValueError", "ModuleNotFoundError"]);
  });

  it("gives each voice only what that one takes", { skip }, async () => {
    const script = `
import json, sys; sys.path.insert(0, sys.argv[1])
from alm_mlx_audio import arguments_for
line = {"text": "Hi.", "voice": "v", "speed": 1.2, "emotion": "sad", "stylePrompt": "slowly", "tags": ["sigh"], "controls": {"temperature": 0.5, "guidance": 3}}
copy = {**line, "referenceAudio": "/ann.wav"}
print(json.dumps([
    arguments_for(line, "qwen3_tts", ["text", "voice", "instruct", "temperature", "speed", "ref_audio"]),
    arguments_for(line, "voxcpm2", ["text", "instruct", "cfg_value", "cfg_scale", "ref_audio"]),
    arguments_for(copy, "voxcpm2", ["text", "instruct", "cfg_value", "cfg_scale", "ref_audio"]),
    arguments_for(line, "chatterbox_turbo", ["text", "ref_audio", "temperature", "cfg_weight"]),
    arguments_for({"text": "Hi."}, "new", ["text"]),
]))`;
    const out = JSON.parse((await run("python3", ["-B", "-c", script, fileURLToPath(new URL("../audio/runners", import.meta.url))])).toString());
    assert.deepEqual(out, [
      { text: "[sigh] Hi.", speed: 1.2, voice: "v", instruct: "sad, slowly", temperature: 0.5 },
      { text: "[sigh] Hi.", instruct: "v, sad, slowly", cfg_value: 3 },
      { text: "[sigh] Hi.", ref_audio: "/ann.wav", instruct: "sad, slowly", cfg_value: 3 },
      { text: "[sigh] Hi.", temperature: 0.5, cfg_weight: 3 },
      { text: "Hi." },
    ]);
  });

  const RUNNERS = fileURLToPath(new URL("../audio/runners", import.meta.url));
  /** What a few lines of Python say, as JSON. */
  const python3 = async (script: string, args: readonly string[] = [], env: Record<string, string> = {}): Promise<unknown> =>
    JSON.parse((await run("python3", ["-B", "-c", `import json, os, sys; sys.path.insert(0, sys.argv[1])\n${script}`, RUNNERS, ...args], { env: { ...process.env, ...env } as Record<string, string> })).toString());

  it("copies nobody with a model that can't, instead of speaking as somebody else", { skip }, async () => {
    const script = `
from alm_mlx_audio import arguments_for
from alm_protocol import code_of
try: arguments_for({"text": "Hi.", "referenceAudio": "/ann.wav"}, "kokoro", ["text", "voice", "kwargs"])
except Exception as error: print(json.dumps(code_of(error)))`;
    assert.equal(await python3(script), "noCloning");
  });

  it("says a seed only when there was one", { skip }, async () => {
    const script = `
from alm_protocol import seed_in
print(json.dumps([seed_in(one) for one in [7, "7", 0, -1, "-1", None, "", "1,2", float("inf"), 2**53]]))`;
    assert.deepEqual(await python3(script), [{ seed: 7 }, { seed: 7 }, { seed: 0 }, {}, {}, {}, {}, {}, {}, {}]);
  });

  it("copies files to names that a shell reads nothing into, where ALM clears up", { skip }, async () => {
    const script = `
from alm_protocol import plain_copies
found = []
for near in sys.argv[3:]:
    folder, copies = plain_copies(near, video=sys.argv[2], audio=sys.argv[2][:-4])
    found.append([os.path.dirname(folder), *(os.path.basename(one) for one in copies.values())])
print(json.dumps(found))`;
    const [plain, odd, own] = [join(root, "plain"), join(root, "é 'x'"), join(root, "own")];
    await Promise.all([plain, odd, own].map((place) => mkdir(place, { recursive: true })));
    const file = join(root, "face.m$(x)");
    await writeFile(file, "x");
    await writeFile(file.slice(0, -4), "x");
    const letters = join(root, "été");
    await mkdir(letters, { recursive: true });
    assert.deepEqual(await python3(script, [file, plain, odd, letters], { TMPDIR: own }), [[plain, "video", "audio.m"], [own, "video", "audio.m"], [own, "video", "audio.m"]]);
  });

  it("keeps a model's Python on this computer", { skip }, async () => {
    const server = createServer((socket) => socket.end()).listen(0, "127.0.0.1");
    after(() => server.close());
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    const script = `
import socket
import alm_protocol
def says(call):
    try: call(); return "went"
    except Exception as error: return type(error).__name__
def by_hand(host, how):
    with socket.socket() as one: getattr(one, how)((host, 9 if host != "127.0.0.1" else int(sys.argv[2])))
print(json.dumps([says(call) for call in [
    lambda: by_hand("127.0.0.1", "connect"), lambda: by_hand("127.0.0.1", "connect_ex"), lambda: socket.create_connection(("localhost", int(sys.argv[2])), 5).close(),
    lambda: by_hand("192.0.2.1", "connect"), lambda: by_hand("192.0.2.1", "connect_ex"), lambda: by_hand("example.com", "connect"), lambda: by_hand("", "connect"),
    lambda: socket.create_connection(("example.com", 443), 1), lambda: __import__("urllib.request").request.urlopen("http://192.0.2.1/", timeout=1),
]]))`;
    const found = (await python3(script, [String(port)], { ALM_OFFLINE: "1", no_proxy: "*" })) as string[];
    assert.deepEqual(found, ["went", "went", "went", "Offline", "Offline", "Offline", "Offline", "Offline", "URLError"]);
  });

  it("runs the makers' own script for lips on plain paths, offline, and clears up whatever happens", { skip }, async () => {
    const [home, weights, job] = [join(root, "makers"), join(root, "lips"), join(root, "a job's own")];
    await Promise.all([join(home, "scripts"), join(home, "configs"), join(weights, "checkpoints"), job].map((place) => mkdir(place, { recursive: true })));
    // It stands in for theirs: it says how it was called, and tries to get out.
    await writeFile(join(home, "scripts/inference.py"), `
import json, os, shutil, socket, sys
asked = dict(zip(sys.argv[1::2], sys.argv[2::2]))
try: socket.create_connection(("192.0.2.1", 80), 1); way = "out"
except OSError as error: way = type(error).__name__
json.dump({"out": asked["--video_out_path"], "video": asked["--video_path"], "way": way, "weights": os.path.isdir("checkpoints")}, open(os.environ["ALM_TEST_NOTE"], "w"))
if os.environ.get("ALM_TEST_FAILS"): raise ValueError(asked["--video_path"])
shutil.copyfile(asked["--video_path"], asked["--video_out_path"])
`);
    const [face, words, note, out] = [join(root, "a face.mp4"), join(root, "words.wav"), join(root, "note"), join(job, "made.mp4")];
    await Promise.all([writeFile(face, "face"), writeFile(words, "words")]);
    const script = `
from alm_latentsync import load, run
from alm_protocol import code_of
try: print(json.dumps(run(load(sys.argv[2]), {"request": {"video": sys.argv[3], "audio": sys.argv[4]}, "out": sys.argv[5]}, lambda *_: None)))
except Exception as error: print(json.dumps([code_of(error), str(error)]))`;
    const small = join(root, "small");
    await mkdir(small, { recursive: true });
    const env = { ALM_OFFLINE: "1", ALM_PACK_HOME: home, ALM_TEST_NOTE: note, TMPDIR: small };
    assert.deepEqual(await python3(script, [weights, face, words, out], env), { path: out, seed: 1247 });
    assert.equal(await readFile(out, "utf8"), "face");
    const said = JSON.parse(await readFile(note, "utf8")) as { out: string; video: string; way: string; weights: boolean };
    assert.deepEqual([said.way, said.weights], ["Offline", true]);
    for (const path of [said.out, said.video]) assert.match(path, new RegExp(`^${small}/alm-[\\w-]+/(?:out|video)\\.mp4$`));
    assert.deepEqual(await readdir(small), []);
    // What goes wrong in there has the paths of somebody's clips in it, and none of that comes out.
    assert.deepEqual(await python3(script, [weights, face, words, out], { ...env, ALM_TEST_FAILS: "1" }), ["failed", "It stopped with 1."]);
    assert.deepEqual(await readdir(small), []);
  });
});
