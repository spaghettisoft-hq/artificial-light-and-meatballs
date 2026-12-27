// The catalog of local tools and models, what a person chose from it, and the installer against a real server on this computer.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import type { JobContext } from "../../apps/worker/src/job.ts";
import { transcribe } from "../../apps/worker/src/jobs/transcribe.ts";
import { voice } from "../../apps/worker/src/jobs/voice.ts";
import { programName } from "../process.ts";
import { run, tool } from "../tool.ts";
import { fitOf, type Machine, mayRecommend } from "../audio/manifest.ts";
import { type CatalogEntry, CUSTOM_MODELS, isModel, loadCatalog, type ModelEntry, ownCatalog, readCurated, type ToolFile } from "../tools/catalog.ts";
import { PLATFORMS } from "../tools/folder.ts";
import { findInstalled, install, type InstallOptions, type Progress, withNeeds } from "../tools/install.ts";
import { acceptRecommended, choose, isLocalSttEnabled, isLocalTtsEnabled, readSelection, recommendedFor, resolveSelected, resolveSelectedStt, resolveSelectedTts, skipLocalModels } from "../tools/select.ts";
import { Listener } from "../voice/listener.ts";
import { chosenEar, RECOMMENDED_FILES } from "../voice/model.ts";
import { Speaker } from "../voice/speaker.ts";
import { SCRATCH_VOICES } from "../voice/voices.ts";
import { scratch } from "./helpers.ts";

const root = await scratch();
let count = 0;
let folder = "";
beforeEach(async () => {
  folder = join(root, `tools ${count++}`);
  await mkdir(folder);
});

const sha = (data: Uint8Array): string => createHash("sha256").update(data).digest("hex");
const idsOf = (entries: readonly CatalogEntry[]): string[] => entries.map(({ id }) => id);

describe("the catalog ALM ships", () => {
  it("has the recommended models that CI keeps", () => {
    const entries = ownCatalog("mac-arm64");
    // What a plain computer gets, because that is what CI has.
    const plain = { fit: ({ hardware }: ModelEntry) => fitOf(hardware, { isApple: false }), isInstalled: () => false, hasPack: () => false };
    const models = (["tts", "stt"] as const).flatMap((kind) => recommendedFor(entries, kind, plain) ?? []).flatMap((one) => withNeeds(one, entries));
    const now = sha(Buffer.from(models.flatMap(({ files }) => files.map((file) => file.sha256)).join()));
    assert.equal(RECOMMENDED_FILES, now, "Put the new checksum in engines/voice/model.ts, so CI downloads the new models.");
  });

  it("has what each system can use, pinned by its size and checksum", async () => {
    for (const platform of PLATFORMS) {
      const { entries, problems } = await loadCatalog({ folder, platform });
      assert.deepEqual(problems, []);
      const everywhere = ["ffmpeg", "kokoro-82m", "espeak-phonemizer", "piper-onnx", "parakeet-tdt-0.6b", "whisper-base", "whisper-large-v3-turbo"];
      const more = {
        "mac-arm64": ["os-voice", "chatterbox-turbo", "qwen3-tts-custom-voice", "voxcpm2", "ace-step", "moss-soundeffect"],
        "mac-x64": ["os-voice"],
        "win-x64": ["os-voice", "ace-step", "heartmula", "moss-soundeffect", "musetalk"],
        "linux-x64": ["ace-step", "heartmula", "diffrhythm", "moss-soundeffect", "musetalk", "latentsync"],
      }[platform];
      assert.deepEqual(idsOf(entries).toSorted(), [...everywhere, ...more].toSorted());
      assert.equal(new Set(idsOf(entries)).size, entries.length);
      assert.equal(entries.filter((one) => one.kind === "tool" && one.recommended).length, 1);
      for (const one of entries) if (isModel(one) && one.recommended) assert(mayRecommend({ codeLicense: one.codeLicense!, weightLicense: one.weightLicense!, outputRights: one.outputRights }), one.id);
      for (const entry of entries) {
        assert.doesNotThrow(() => withNeeds(entry, entries));
        for (const file of entry.files) assert("url" in file && file.url.startsWith("https://") && file.bytes && file.sha256);
      }
      const programs = entries.find(({ id }) => id === "ffmpeg")?.files.flatMap((file) => ("take" in file ? Object.values(file.take) : []));
      assert(programs?.includes(platform === "win-x64" ? "ffmpeg.exe" : "ffmpeg") && programs.includes(platform === "win-x64" ? "ffprobe.exe" : "ffprobe"));
    }
    // One it doesn't know gets only what runs everywhere.
    const elsewhere = idsOf((await loadCatalog({ folder, platform: "plan9-x64" as "mac-x64" })).entries);
    assert(!elsewhere.includes("ffmpeg") && !elsewhere.includes("os-voice") && elsewhere.includes("kokoro-82m"));
  });

  it("says what a sound may be used for, and who made each model", async () => {
    const { entries } = await loadCatalog({ folder, platform: "mac-arm64" });
    const get = (id: string) => entries.find((one) => one.id === id);
    const kokoro = get("kokoro-82m");
    assert(kokoro?.kind === "tts" && kokoro.outputRights === "cleared" && kokoro.license.name === "Apache-2.0" && kokoro.codeLicense?.spdx === "MIT");
    assert.deepEqual(kokoro.requires, ["espeak-phonemizer"]);
    const system = get("os-voice");
    assert(system?.kind === "tts" && system.outputRights === "temp" && system.size === 0);
    assert.match(get("parakeet-tdt-0.6b")?.attribution ?? "", /NVIDIA.*CC BY 4\.0/);
    assert.equal(get("espeak-phonemizer")?.license.name, "GPL-3.0-or-later");
  });

  it("gives every scratch voice a voice in each model that has several, and none that isn't downloaded", async () => {
    const { entries } = await loadCatalog({ folder, platform: "mac-arm64" });
    for (const entry of entries) {
      if (entry.kind !== "tts" || Object.keys(entry.voices).length === 0) continue;
      const ids = SCRATCH_VOICES.map(({ id }) => id);
      // ALM's own come first. One with people of its own has those as well.
      assert.deepEqual(Object.keys(entry.voices).slice(0, ids.length).toSorted(), ids.toSorted(), entry.id);
      if (entry.adapter === "mlx-audio") continue;
      const files = entry.files.flatMap((file) => ("path" in file ? [file.path] : []));
      if (entry.adapter === "kokoro") for (const own of Object.values(entry.voices)) assert(files.includes(`voices/${own}.bin`));
      else assert.equal(new Set(Object.values(entry.voices)).size, SCRATCH_VOICES.length);
    }
    const qwen = entries.find(({ id }) => id === "qwen3-tts-custom-voice");
    assert(qwen?.kind === "tts" && qwen.voices.ryan === "ryan" && qwen.voices.am_michael === "ryan");
  });

  it("refuses a mistake in its own list", () => {
    const good = { id: "a", version: "1", kind: "tool", name: "A", description: "A.", license: { name: "MIT", url: "https://example.com" }, platforms: {} };
    // JSON has no `undefined`, so a field that is one isn't there.
    const read = (change: object) => readCurated(JSON.parse(JSON.stringify({ version: 1, entries: [{ ...good, ...change }] })), "mac-arm64");
    assert.deepEqual(read({}), []);
    const file = { path: "a", url: "https://example.com/a", bytes: 1, sha256: "0".repeat(64) };
    assert.equal(read({ platforms: { any: { files: [file] } } }).length, 1);
    const bad = [{ ...file, sha256: "abc" }, { ...file, bytes: 0 }, { ...file, path: "../a" }, { ...file, path: "/a" }, { ...file, path: "a\\b" }, { ...file, url: "http://example.com/a" }, { path: "a", url: file.url }];
    for (const one of bad) assert.throws(() => read({ platforms: { any: { files: [one] } } }), JSON.stringify(one));
    const box = (member: string) => ({ url: file.url, bytes: 1, sha256: file.sha256, take: { [member]: "a" }, unpackedBytes: 1 });
    assert.equal(read({ platforms: { any: { files: [box("box-1.0_x/bin/thing.exe")] } } }).length, 1);
    for (const member of ["-x", "--use-compress-program=touch x", "../a", "a/../../b", "a/..", "/a", "a//b", "a\\b", "C:a", "*", "a?", "[a]", "a\nb", ""]) {
      assert.throws(() => read({ platforms: { any: { files: [box(member)] } } }), JSON.stringify(member));
    }
    const terms = (spdx: string) => ({ spdx, url: "https://example.com" });
    const kokoro = { kind: "tts", adapter: "kokoro", outputRights: "temp", license: undefined, codeLicense: terms("MIT"), weightLicense: terms("MIT"), runtime: "onnx", hardware: { tiers: ["cpu"] } };
    assert.doesNotThrow(() => read({ ...kokoro, voices: { af_heart: "af_heart" } }));
    assert.throws(() => read({ ...kokoro, voices: { af_heart: "../../escape" } }));
    for (const id of ["selection.json", "custom-models.json"]) assert.throws(() => read({ id }), id);
    assert.throws(() => read({ surprise: true }));
    assert.throws(() => read({ platforms: { "mac-ppc": { files: [] } } }));
    assert.throws(() => read({ ...kokoro, outputRights: undefined }), "A voice has to say what its sounds may be used for.");
    assert.throws(() => read({ ...kokoro, license: good.license }), "One license for all of it hides which part is free.");
    // ALM recommends only what is free for a commercial: its code, its weights and its sounds, each by itself and on every system.
    const clean = { ...kokoro, outputRights: "cleared", recommended: true };
    for (const spdx of ["Apache-2.0", "MIT", "BSD-3-Clause", "BSD-2-Clause", "ISC"]) assert.doesNotThrow(() => read({ ...clean, codeLicense: terms(spdx), weightLicense: terms(spdx) }), spdx);
    for (const spdx of ["CC-BY-NC-4.0", "CC-BY-4.0", "GPL-3.0-or-later", "CreativeML-OpenRAIL++-M", "Apache-2.0 AND CC-BY-NC-4.0", "mit", "Other"]) {
      for (const part of ["codeLicense", "weightLicense"]) {
        assert.throws(() => read({ ...clean, [part]: terms(spdx) }), /free for commercial use/, `${part} ${spdx}`);
        assert.throws(() => read({ ...clean, platforms: { "mac-arm64": { files: [file], [part]: terms(spdx) } } }), /free for commercial use/, `${part} ${spdx} on one system`);
        assert.doesNotThrow(() => read({ ...clean, recommended: false, [part]: terms(spdx) }));
      }
    }
    for (const outputRights of ["temp", "unknown"]) assert.throws(() => read({ ...clean, outputRights }), /free for commercial use/);
    for (const odd of [{ hardware: { tiers: ["quantum"] } }, { runtime: "docker" }, { controls: { provider: { type: "string", title: "Who" } } }, { kind: "music", voices: { af_heart: "x" } }]) assert.throws(() => read({ ...kokoro, ...odd }), JSON.stringify(odd));
    for (const id of ["packs"]) assert.throws(() => read({ id }), id);
  });
});

describe("models a person adds", () => {
  const whisper = (extra: object = {}): object => ({ id: "my-whisper", version: "1", kind: "stt", adapter: "whisper", name: "Mine", files: [{ path: "model.bin", file: join(root, "mine.bin") }], ...extra });
  const add = (...models: unknown[]): Promise<void> => writeFile(join(folder, CUSTOM_MODELS), JSON.stringify({ version: 1, models }));

  it("are there next to ALM's own, from a file or an address", async () => {
    const files = [{ path: "model.onnx", url: "https://example.com/v.onnx", sha256: "a".repeat(64) }, { path: "model.onnx.json", file: join(root, "v.json") }];
    await add(whisper(), { id: "my-voice", version: "2", kind: "tts", adapter: "piper-onnx", name: "Mine", files, voices: { af_heart: "p1" } });
    const { entries, problems } = await loadCatalog({ folder, platform: "mac-arm64" });
    assert.deepEqual(problems, []);
    const mine = entries.find(({ id }) => id === "my-voice");
    // Nobody said what its sounds may be used for, so not for a public film.
    assert(mine?.kind === "tts" && mine.custom && !mine.recommended && mine.outputRights === "temp");
    assert.deepEqual(idsOf(withNeeds(mine, entries)), ["espeak-phonemizer", "my-voice"]);
    await choose({ tts: "my-voice", stt: "my-whisper" }, { folder });
    assert.equal((await resolveSelectedTts({ folder }))?.id, "my-voice");
    assert.equal((await resolveSelectedStt({ folder }))?.id, "my-whisper");
  });

  it("need no more than their entry, whatever they do and whatever can be set about them", async () => {
    const from = (path: string) => [{ path, file: join(root, "mine.bin") }];
    const swing = { type: "number", title: "Swing", minimum: 0, maximum: 1 };
    await add(
      { id: "my-band", version: "1", kind: "music", adapter: "ace-step", name: "Mine", files: from("weights.bin"), controls: { swing } },
      { id: "my-actor", version: "1", kind: "tts", adapter: "mlx-audio", name: "Mine", files: from("config.json"), voices: { ann: "Ann" }, outputRights: "cleared" },
      { id: "my-piper", version: "1", kind: "tts", adapter: "piper-onnx", name: "Mine", files: ["model.onnx", "model.onnx.json"].flatMap(from), requires: [] },
      { id: "odd-1", version: "1", kind: "music", adapter: "kokoro", name: "Mine", files: from("x") },
      { id: "odd-2", version: "1", kind: "music", adapter: "ace-step", name: "Mine", files: from("x"), controls: { swing: { ...swing, minimum: 2 } } },
      { id: "odd-3", version: "1", kind: "tts", adapter: "os-voice", name: "Mine", files: from("x") },
    );
    const { entries, problems } = await loadCatalog({ folder, platform: "linux-x64" });
    const mine = entries.filter((one) => one.custom && isModel(one)) as ModelEntry[];
    assert.deepEqual(mine.map(({ id, kind, requires, outputRights, runtime }) => [id, kind, requires, outputRights, runtime]), [
      ["my-band", "music", [], "temp", "cuda"],
      // Only what asks for the phonemizer brings it along, and a model can say that it needs none.
      ["my-actor", "tts", [], "cleared", "mlx"],
      ["my-piper", "tts", [], "temp", "onnx"],
    ]);
    assert.deepEqual(mine[0]?.controls, { swing });
    assert.equal(problems.length, 3);
    for (const [index, wanted] of [/adapter: ALM has no adapter of that name/, /controls: swing: Its minimum/, /adapter: ALM has no adapter/].entries()) assert.match(problems[index] ?? "", wanted);
    await choose({ music: "my-band" }, { folder });
    assert.equal((await resolveSelected("music", { folder }))?.id, "my-band");
  });

  it("can't have an id that ALM uses, not even on another system", async () => {
    await add(whisper({ id: "os-voice" }), whisper(), whisper());
    const { entries, problems } = await loadCatalog({ folder, platform: "linux-x64" });
    assert.deepEqual(idsOf(entries.filter((one) => one.custom)), ["my-whisper"]);
    assert.match(problems[0] ?? "", /already is one called os-voice/);
    assert.match(problems[1] ?? "", /already is one called my-whisper/);
  });

  it("are left out one by one when something is wrong with them, and each says what", async () => {
    const bad: [object, RegExp][] = [
      [{ id: "kokoro-82m" }, /already is one called kokoro-82m/],
      [{ id: "../up" }, /id: An id has/],
      [{ id: "none" }, /ALM uses that word/],
      [{ id: "selection.json" }, /ALM uses that word/],
      [{ id: "custom-models.json" }, /ALM uses that word/],
      [{ version: ".." }, /version: A version has/],
      [{ adapter: "magic" }, /adapter/],
      [{ kind: "tool" }, /kind/],
      [{ files: [] }, /files/],
      // The server leaves these out too: `apps/api/src/tools/catalog.rs`.
      [{ kind: "music", adapter: "ace-step", files: [] }, /files/],
      [{ kind: "music", adapter: "ace-step", outputRights: "blocked" }, /outputRights/],
      [{ kind: "music", adapter: "ace-step", requires: ["recommended"] }, /requires/],
      [{ adapter: "mlx--audio" }, /adapter/],
      [{ files: [{ path: "other.bin", file: join(root, "mine.bin") }] }, /needs a file with the path model\.bin/],
      [{ files: [{ path: "model.bin", file: "mine.bin" }] }, /files\.0\.file: This has to be the whole path/],
      [{ files: [{ path: "../model.bin", file: join(root, "mine.bin") }] }, /files\.0\.path: This has to be a path inside/],
      [{ files: [{ path: "model.bin", url: "https://example.com/m.bin" }] }, /files\.0\.sha256/],
      [{ files: [{ path: "model.bin", url: "http://example.com/m.bin", sha256: "a".repeat(64) }] }, /files\.0\.url: This has to be an https address/],
      [{ surprise: 1 }, /surprise/],
    ];
    await add(...bad.map(([change]) => whisper(change)), "nonsense", whisper());
    const { entries, problems } = await loadCatalog({ folder });
    assert.deepEqual(idsOf(entries.filter((one) => one.custom)), ["my-whisper"]);
    assert.equal(problems.length, bad.length + 1);
    for (const [index, [, wanted]] of bad.entries()) assert.match(problems[index] ?? "", wanted);
    for (const text of ["{", "[]", '{"version":2,"models":[]}']) {
      await writeFile(join(folder, CUSTOM_MODELS), text);
      const broken = await loadCatalog({ folder });
      assert.equal(broken.problems.length, 1);
      assert(broken.entries.length > 0, "ALM's own are still there.");
    }
  });
});

describe("a Kokoro model a person adds", () => {
  const problemsOf = async (names: string[], voices?: object): Promise<readonly string[]> => {
    const files = ["tokenizer.json", "onnx/model.onnx", ...names.map((name) => `voices/${name}.bin`)].map((path) => ({ path, file: join(root, "mine.bin") }));
    await writeFile(join(folder, CUSTOM_MODELS), JSON.stringify({ version: 1, models: [{ id: "my-kokoro", version: "1", kind: "tts", adapter: "kokoro", name: "Mine", files, voices }] }));
    const { entries, problems } = await loadCatalog({ folder });
    assert.equal(entries.some(({ id }) => id === "my-kokoro"), problems.length === 0);
    return problems;
  };

  it("has a file for each voice", async () => {
    assert.deepEqual(await problemsOf(["mine", "yours"], { af_heart: "mine", am_puck: "yours" }), []);
    assert.match((await problemsOf(["mine"], { af_heart: "mine", am_puck: "yours" })).join(), /none with the path voices\/yours\.bin/);
    assert.deepEqual(await problemsOf(["af_heart"]), []);
    assert.match((await problemsOf(["mine"])).join(), /none with the path voices\/af_heart\.bin/);
  });

  it("can't have a voice that leads out of its folder", async () => {
    for (const own of ["../../escape", "..", ".hidden", "a/b", "a\\b", "/a", "a..b"]) {
      assert.match((await problemsOf(["af_heart"], { af_heart: own })).join(), /voices: For kokoro a voice has to be the name of its file/, own);
    }
  });
});

describe("what a person chose", () => {
  it("is ALM's own pick until they say something, and after they accept it", async () => {
    assert.deepEqual(await readSelection(folder), { tts: "recommended", stt: "recommended", decided: false });
    for (const accept of [false, true]) {
      if (accept) await acceptRecommended({ folder });
      assert.equal((await resolveSelectedTts({ folder }))?.id, "kokoro-82m");
      assert.equal((await resolveSelectedStt({ folder, machine: { isApple: false } }))?.id, "whisper-base");
      assert.equal((await readSelection(folder)).decided, accept);
    }
    assert(!existsSync(join(folder, "kokoro-82m")), "Choosing installs nothing.");
  });

  it("is the largest that fits this computer and can run, and one that is here goes first", async () => {
    const [mac, small, card, plain] = [{ isApple: true, ramGb: 48 }, { isApple: true, ramGb: 16 }, { isApple: false, ramGb: 64, vramGb: 24 }, { isApple: false }];
    const on = (platform: "mac-arm64" | "linux-x64") => async (kind: "tts" | "stt" | "music" | "sfx_text" | "lipsync" | "sfx_video", machine: Machine) => (await resolveSelected(kind, { folder, platform, machine }))?.id;
    const [onMac, onLinux] = [on("mac-arm64"), on("linux-x64")];
    assert.equal(await onMac("tts", mac), "kokoro-82m", "The others need a pack.");
    // Every one that fits needs a pack, so it names the one to get it for.
    assert.deepEqual([await onMac("music", small), await onMac("sfx_text", mac), await onLinux("lipsync", card), await onLinux("sfx_text", card)], ["ace-step", "moss-soundeffect", "musetalk", "moss-soundeffect"]);
    assert.deepEqual([await onMac("sfx_text", small), await onLinux("music", plain), await onMac("lipsync", mac), await onLinux("sfx_video", card)], [undefined, undefined, undefined, undefined]);
    assert.deepEqual([await onMac("stt", mac), await onLinux("stt", card), await onLinux("stt", plain)], ["whisper-large-v3-turbo", "whisper-large-v3-turbo", "whisper-base"]);

    const pack = (text: object) => mkdir(join(folder, "packs/mlx-audio"), { recursive: true }).then(() => writeFile(join(folder, "packs/mlx-audio/pack.json"), JSON.stringify(text)));
    for (const odd of [{ version: 1, python: "python3" }, { version: 1, python: join(folder, "gone") }, { version: 1, python: folder }, { version: 2, python: process.execPath }, { version: 1, python: process.execPath, install: "x" }, { version: 1, command: [] }]) {
      await pack(odd);
      assert.equal(await onMac("tts", mac), "kokoro-82m", JSON.stringify(odd));
    }
    await pack({ version: 1, python: process.execPath });
    assert.deepEqual([await onMac("tts", mac), await onMac("tts", small), await onMac("tts", plain)], ["qwen3-tts-custom-voice", "chatterbox-turbo", "kokoro-82m"]);

    const put = async (id: string) => {
      const entry = ownCatalog("mac-arm64").find((one) => one.id === id)!;
      const home = join(folder, id, entry.version);
      const files = entry.files.flatMap((file) => ("path" in file ? [{ path: file.path, bytes: 0 }] : []));
      for (const { path } of files) await mkdir(dirname(join(home, path)), { recursive: true }).then(() => writeFile(join(home, path), ""));
      await writeFile(join(home, "receipt.json"), JSON.stringify({ version: 1, from: entry.files.map(({ sha256 }) => sha256), files, installedAt: "" }));
    };
    await put("kokoro-82m");
    assert.equal(await onMac("tts", mac), "kokoro-82m", "A new pack changes nobody's voices.");
    await put("voxcpm2");
    assert.deepEqual([await onMac("tts", mac), await onMac("tts", small)], ["voxcpm2", "kokoro-82m"]);
    await put("parakeet-tdt-0.6b");
    assert.equal(await onMac("stt", mac), "parakeet-tdt-0.6b", "ALM's pick from before goes on working where it is.");
    await put("whisper-base");
    assert.equal(await onMac("stt", mac), "whisper-base");
  });

  it("is read from a file that has only a voice and dictation, and keeps what else was chosen", async () => {
    await writeFile(join(folder, "selection.json"), JSON.stringify({ version: 1, tts: "none", stt: "none" }));
    assert.deepEqual(await readSelection(folder), { tts: "none", stt: "none", decided: true });
    await choose({ music: "none" }, { folder });
    await choose({ tts: "recommended" }, { folder });
    assert.deepEqual(await readSelection(folder), { tts: "recommended", stt: "none", music: "none", decided: true });
    assert.equal(await resolveSelected("music", { folder }), undefined);
    await assert.rejects(choose({ music: "kokoro-82m" }, { folder }), /no music model called kokoro-82m/);
  });

  it("is kept, one kind at a time", async () => {
    await choose({ stt: "whisper-base" }, { folder });
    await choose({ tts: "piper-onnx" }, { folder });
    assert.equal((await resolveSelectedTts({ folder }))?.adapter, "piper-onnx");
    assert.equal((await resolveSelectedStt({ folder }))?.adapter, "whisper");
    assert.deepEqual(await readdir(folder), ["selection.json"], "Nothing half written is left.");
  });

  it("can be to use no local model at all", async () => {
    await skipLocalModels({ folder });
    assert.equal(await resolveSelectedTts({ folder }), undefined);
    assert.equal(await resolveSelectedStt({ folder }), undefined);
    assert.deepEqual([await isLocalTtsEnabled(folder), await isLocalSttEnabled(folder)], [false, false]);
    await choose({ tts: "recommended" }, { folder });
    assert.deepEqual([await isLocalTtsEnabled(folder), await isLocalSttEnabled(folder)], [true, false]);
  });

  it("can't be something that isn't there, and never turns into something else when it goes", async () => {
    await assert.rejects(choose({ tts: "nobody" }, { folder }), /no voice model called nobody/);
    await assert.rejects(choose({ tts: "whisper-base" }, { folder }), /no voice model called whisper-base/);
    await assert.rejects(choose({ tts: "os-voice" }, { folder, platform: "linux-x64" }), /os-voice/);
    assert.equal((await readSelection(folder)).decided, false);
    await writeFile(join(folder, "selection.json"), JSON.stringify({ version: 1, tts: "gone", stt: "gone" }));
    await assert.rejects(resolveSelectedTts({ folder }), /no voice model called gone/);
    await choose({ tts: "kokoro-82m" }, { folder });
    assert.equal((await resolveSelectedTts({ folder }))?.id, "kokoro-82m");
  });
});

describe("installing", () => {
  const model = Buffer.from(Array.from({ length: 200_000 }, (_, n) => (n * 7919) % 251));
  /** Each request that came, with the range it asked for. */
  let asked: string[] = [];
  let served: Record<string, Buffer> = {};
  /** Hangs up after this many bytes of a file. */
  let cutAt: number | undefined;
  let canResume = true;
  /** Where a name leads instead of to a file. */
  let moved: Record<string, string> = {};
  const server = createServer((request, response) => {
    const name = request.url?.slice(1) ?? "";
    const range = canResume ? request.headers.range : undefined;
    asked.push(`${name} ${request.headers.range ?? "all"}`);
    if (moved[name]) return void response.writeHead(302, { location: moved[name] }).end();
    const body = served[name];
    if (!body) return void response.writeHead(404).end();
    const from = Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0);
    if (range && from >= body.length) return void response.writeHead(416).end();
    response.writeHead(range ? 206 : 200, { "content-length": body.length - from, ...(range && { "content-range": `bytes ${from}-${body.length - 1}/${body.length}` }) });
    if (cutAt === undefined) return void response.end(body.subarray(from));
    response.write(body.subarray(from, cutAt), () => setTimeout(() => response.destroy(), 50));
  });
  before(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)));
  after(() => server.close());
  const address = (name: string): string => `http://127.0.0.1:${(server.address() as AddressInfo).port}/${name}`;
  beforeEach(() => {
    asked = [];
    served = { "model.bin": model };
    cutAt = undefined;
    canResume = true;
    moved = {};
  });

  const entryOf = (files: ToolFile[], extra: object = {}): CatalogEntry =>
    ({ id: "thing", version: "1", kind: "stt", adapter: "whisper", runtime: "ggml", hardware: { tiers: ["cpu"] }, controls: {}, wasRecommended: false, name: "Thing", description: "", recommended: false, requires: [], license: { name: "MIT" }, custom: false, files, size: files.reduce((sum, file) => sum + ("url" in file ? (file.bytes ?? 0) : 0), 0), ...extra });
  const one = (extra: object = {}): ToolFile => ({ path: "deep/model.bin", url: address("model.bin"), bytes: model.length, sha256: sha(model), ...extra });
  const start = (entry: CatalogEntry, options: InstallOptions = {}): Promise<string> => install(entry, { folder, freeBytes: async () => 1e12, ...options });
  const partOf = (data: Uint8Array, id = "thing"): string => join(folder, ".downloads", `${id}@1-${sha(data)}.part`);
  const lockOf = (id = "thing"): string => join(folder, ".downloads", `${id}@1.lock`);
  /** Nothing of a failed install may look like one that worked. */
  const assertNotThere = async (entry: CatalogEntry): Promise<void> => {
    assert.equal(await findInstalled(entry, folder), undefined);
    assert(!existsSync(join(folder, entry.id, entry.version)), "Its folder isn't there.");
    assert(!(await readdir(folder, { recursive: true })).some((path) => path.endsWith("receipt.json")), "No receipt is left.");
  };

  it("downloads, checks and keeps a receipt, and the next start reads only that", async () => {
    const entry = entryOf([one()]);
    const seen: Progress[] = [];
    const home = await start(entry, { onProgress: (progress) => seen.push(progress) });
    assert.equal(home, join(folder, "thing", "1"));
    assert.deepEqual(await readFile(join(home, "deep/model.bin")), model);
    assert(seen.every((now, index) => now.id === "thing" && now.totalBytes === model.length && now.doneBytes >= (seen[index - 1]?.doneBytes ?? 0)));
    assert.equal(seen.at(-1)?.doneBytes, model.length);
    assert.deepEqual(await readdir(join(folder, ".downloads")), []);
    assert.deepEqual(await readdir(join(folder, ".staging")), []);
    // The same length with other bytes. Only somebody who read the whole model again would notice.
    await writeFile(join(home, "deep/model.bin"), Buffer.alloc(model.length));
    assert.equal(await start(entry), home);
    assert.deepEqual(asked, ["model.bin all"]);
  });

  it("goes on from where it stopped, also after a crash", async () => {
    const entry = entryOf([one()]);
    cutAt = 60_000;
    await assert.rejects(start(entry), /stopped downloading\. Try again/);
    await assertNotThere(entry);
    const had = (await stat(partOf(model))).size;
    assert(had > 0 && had <= 60_000);
    // A crash leaves its lock behind too, with the number of a program that is gone.
    await writeFile(lockOf(), "99999999");
    cutAt = undefined;
    const seen: number[] = [];
    await start(entry, { onProgress: ({ doneBytes }) => seen.push(doneBytes) });
    assert.equal(seen[0], had);
    assert.equal(asked.at(-1), `model.bin bytes=${had}-`);
    assert.deepEqual(await readFile(join(folder, "thing/1/deep/model.bin")), model);
  });

  it("starts over when the server can't go on, or has nothing more", async () => {
    await mkdir(join(folder, ".downloads"));
    await writeFile(partOf(model), model.subarray(0, 1_000));
    canResume = false;
    assert.deepEqual(await readFile(join(await start(entryOf([one()])), "deep/model.bin")), model);
    // Too much of it, from an address that doesn't say how long it is.
    canResume = true;
    await writeFile(partOf(model, "open"), Buffer.concat([model, model]));
    const { bytes: _, ...open } = one() as { bytes: number } & ToolFile;
    assert.deepEqual(await readFile(join(await start(entryOf([open as ToolFile], { id: "open" })), "deep/model.bin")), model);
  });

  it("throws away what has the wrong checksum or length, and leaves no receipt", async () => {
    const other = Buffer.from(model).fill(1, 100, 200);
    const cases: [Buffer, ToolFile][] = [
      [other, one()],
      [model.subarray(0, -1), one()],
      [Buffer.concat([model, Buffer.from("more")]), one()],
      [model, one({ bytes: model.length + 1 })],
      [model, one({ bytes: model.length - 1 })],
    ];
    for (const [body, file] of cases) {
      served["model.bin"] = body;
      const entry = entryOf([file]);
      await assert.rejects(start(entry), /isn't what ALM expected from 127\.0\.0\.1/);
      await assertNotThere(entry);
      assert(!existsSync(partOf(model)), "The next try starts clean.");
    }
    served = {};
    await assert.rejects(start(entryOf([one()])), /answered with 404/);
    served["model.bin"] = model;
    await start(entryOf([one()]));
  });

  it("takes only what it wants out of an archive, all or nothing", async () => {
    const box = join(root, "box");
    await mkdir(join(box, "bin"), { recursive: true });
    await writeFile(join(box, "bin/thing"), "#!/bin/sh\necho it runs\n");
    await writeFile(join(box, "bin/other"), "not wanted");
    await run("tar", ["-czf", join(root, "box.tgz"), "-C", root, "box"]);
    const packed = await readFile(join(root, "box.tgz"));
    served["box.tgz"] = packed;
    const archive = (take: Record<string, string>): ToolFile => ({ url: address("box.tgz"), bytes: packed.length, sha256: sha(packed), take, unpackedBytes: 1_000 });
    const broken = entryOf([one(), archive({ "box/bin/thing": "thing", "box/bin/missing": "missing" })], { kind: "tool" });
    await assert.rejects(start(broken));
    await assertNotThere(broken);
    assert.deepEqual(await readdir(join(folder, ".staging")), []);
    const home = await start(entryOf([archive({ "box/bin/thing": "thing" })], { kind: "tool" }));
    assert.deepEqual((await readdir(home)).toSorted(), ["receipt.json", "thing"]);
    if (process.platform !== "win32") assert.equal((await run(join(home, "thing"), [])).toString(), "it runs\n");
  });

  it("takes no link and nothing outside out of an archive", { skip: process.platform === "win32" && "Links need more rights there." }, async () => {
    const box = join(root, "trap");
    await mkdir(join(box, "folder"), { recursive: true });
    await writeFile(join(root, "secret"), "secret", { mode: 0o600 });
    await symlink(join(root, "secret"), join(box, "link"));
    await writeFile(join(box, "-thing"), "a thing");
    await run("tar", ["-czf", join(root, "trap.tgz"), "-C", box, "link", "folder"]);
    await run("tar", ["-czf", join(root, "dash.tgz"), "-C", box, "--", "-thing"]);
    const archive = async (name: string, take: Record<string, string>): Promise<CatalogEntry> => {
      const packed = await readFile(join(root, name));
      served[name] = packed;
      return entryOf([{ url: address(name), bytes: packed.length, sha256: sha(packed), take, unpackedBytes: 1_000 }], { kind: "tool" });
    };
    for (const member of ["link", "folder"]) {
      const trap = await archive("trap.tgz", { [member]: "thing" });
      await assert.rejects(start(trap), /isn't a plain file/);
      await assertNotThere(trap);
    }
    assert.equal((await stat(join(root, "secret"))).mode & 0o777, 0o600, "What the link leads to is as it was.");
    // The catalog refuses these names. The installer doesn't rely on that.
    const marker = join(root, "ran");
    await assert.rejects(start(await archive("dash.tgz", { [`--use-compress-program=touch ${marker}`]: "thing" })));
    assert(!existsSync(marker));
    await assert.rejects(start(await archive("dash.tgz", { "../secret": "thing" })));
    await assert.rejects(start(await archive("dash.tgz", { "-thing": "../../thing" })), /isn't inside its own folder/);
    assert(!existsSync(join(folder, "thing")));
    assert.equal(await readFile(join(await start(await archive("dash.tgz", { "-thing": "thing" })), "thing"), "utf8"), "a thing");
  });

  it("follows a redirect only to a safe address, and not for ever", async () => {
    const { fetch } = globalThis;
    const hosts: string[] = [];
    globalThis.fetch = (input, init) => {
      const { hostname } = new URL(String(input));
      hosts.push(hostname);
      return hostname === "127.0.0.1" ? fetch(input, init) : assert.fail(`It went to ${hostname}.`);
    };
    try {
      const entry = entryOf([one({ url: address("old") })]);
      for (const to of ["http://example.com/model.bin", "//example.com/model.bin", "file:///etc/hosts", "http://"]) {
        moved = { old: "newer", newer: to };
        await assert.rejects(start(entry), /led to an address that isn't safe/, to);
        await assertNotThere(entry);
      }
      moved = { old: "old" };
      await assert.rejects(start(entry), /redirected too many times/);
      await assert.rejects(start(entryOf([one({ url: "http://example.com/model.bin" })])), /isn't safe/);
      assert(hosts.every((host) => host === "127.0.0.1"));
      // It still goes on from where it stopped.
      moved = { old: "newer", newer: address("model.bin") };
      await writeFile(partOf(model), model.subarray(0, 1_000));
      assert.deepEqual(await readFile(join(await start(entry), "deep/model.bin")), model);
      assert.equal(asked.at(-1), "model.bin bytes=1000-");
    } finally {
      globalThis.fetch = fetch;
    }
  });

  it("leaves the version before it alone when an update fails", async () => {
    const before = entryOf([one()]);
    const home = await start(before);
    const update = entryOf([one({ sha256: "0".repeat(64) })], { version: "2" });
    await assert.rejects(start(update), /isn't what ALM expected/);
    assert.equal(await findInstalled(before, folder), home);
    // The same version with another checksum. What is there stays until its successor is whole.
    await assert.rejects(start(entryOf([one({ sha256: "0".repeat(64) })])), /isn't what ALM expected/);
    assert.equal(await findInstalled(before, folder), home);
    assert.deepEqual(await readFile(join(home, "deep/model.bin")), model);
  });

  it("puts a damaged one right", async () => {
    const entry = entryOf([one()]);
    const home = await start(entry);
    const damage = [() => truncate(join(home, "deep/model.bin"), 5), () => rm(join(home, "deep/model.bin")), () => rm(join(home, "receipt.json")), () => writeFile(join(home, "receipt.json"), "{")];
    for (const harm of damage) {
      await harm();
      assert.equal(await findInstalled(entry, folder), undefined);
      await start(entry);
      assert.deepEqual(await readFile(join(home, "deep/model.bin")), model);
    }
  });

  it("asks for nothing when the disk is too full", async () => {
    const entry = entryOf([one()]);
    await assert.rejects(start(entry, { freeBytes: async () => 1_000 }), /There isn't enough room for Thing\. It needs 0\.2 GB/);
    assert.deepEqual(asked, []);
    await assertNotThere(entry);
  });

  it("stops at once when it is cancelled, and keeps what it has", async () => {
    const entry = entryOf([one()]);
    const cancel = new AbortController();
    cutAt = 60_000;
    await assert.rejects(start(entry, { signal: cancel.signal, onProgress: ({ doneBytes }) => doneBytes > 0 && cancel.abort(new Error("he stopped it")) }), /he stopped it/);
    await assertNotThere(entry);
    assert(!existsSync(lockOf()));
    cutAt = undefined;
    await start(entry);
    assert((await stat(join(folder, "thing/1/deep/model.bin"))).size === model.length);
  });

  it("is done by one at a time", async () => {
    const both = await Promise.allSettled([start(entryOf([one()])), start(entryOf([one()]))]);
    assert.deepEqual(both.map(({ status }) => status).toSorted(), ["fulfilled", "rejected"]);
    assert.match(String(both.find((result) => result.status === "rejected")?.reason), /Thing is already being installed/);
  });

  it("never waits for a lock that names no program", async () => {
    await mkdir(join(folder, ".downloads"));
    for (const [index, text] of ["", "0", "-1", "nonsense"].entries()) {
      const id = `thing${index}`;
      await writeFile(lockOf(id), text);
      await start(entryOf([one()], { id }));
    }
  });

  it("brings the same file for two entries at once", async () => {
    const homes = await Promise.all([start(entryOf([one()], { id: "a-1", version: "2" })), start(entryOf([one()], { id: "a", version: "1-2" }))]);
    for (const home of homes) assert.deepEqual(await readFile(join(home, "deep/model.bin")), model);
  });

  it("copies a file that a person has already, and checks it when they gave a checksum", async () => {
    const own = join(root, "own model.bin");
    await writeFile(own, model);
    const home = await start(entryOf([{ path: "model.bin", file: own }]));
    assert.deepEqual(await readFile(join(home, "model.bin")), model);
    assert.deepEqual(await readFile(own), model, "Theirs stays.");
    const wrong = entryOf([{ path: "model.bin", file: own, sha256: "0".repeat(64) }], { id: "wrong" });
    await assert.rejects(start(wrong), /doesn't have the checksum/);
    await assert.rejects(start(entryOf([{ path: "model.bin", file: join(root, "gone.bin") }], { id: "gone" })), /can't be read/);
    assert.equal(await findInstalled(wrong, folder), undefined);
    assert.deepEqual(asked, []);
  });
});

describe("the FFmpeg that runs", () => {
  const { ALM_TOOLS_DIR, ALM_FFMPEG_DIR } = process.env;
  const put = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  afterEach(() => {
    put("ALM_TOOLS_DIR", ALM_TOOLS_DIR);
    put("ALM_FFMPEG_DIR", ALM_FFMPEG_DIR);
  });

  it("is the one a setting names, then the one ALM installed, and never a folder", async (test) => {
    put("ALM_TOOLS_DIR", folder);
    put("ALM_FFMPEG_DIR", undefined);
    const entry = ownCatalog().find(({ id }) => id === "ffmpeg");
    if (!entry) return test.skip("The catalog has no FFmpeg for this system.");
    const home = join(folder, "ffmpeg", entry.version);
    await mkdir(home, { recursive: true });
    const elsewhere = tool("ffmpeg");
    assert(!elsewhere.startsWith(folder), "It isn't installed yet, whatever folders are there.");
    const files: { path: string; bytes: number }[] = [];
    for (const file of entry.files) {
      for (const path of "take" in file ? Object.values(file.take) : [file.path]) {
        await writeFile(join(home, path), "x");
        files.push({ path, bytes: 1 });
      }
    }
    await writeFile(join(home, "receipt.json"), JSON.stringify({ version: 1, from: entry.files.map(({ sha256 }) => sha256), files, installedAt: "" }));
    for (const name of ["ffmpeg", "ffprobe"] as const) {
      assert.equal(tool(name), join(home, programName(name)));
      assert((await stat(tool(name))).isFile());
    }
    put("ALM_FFMPEG_DIR", join(root, "mine"));
    assert.equal(tool("ffmpeg"), join(root, "mine", programName("ffmpeg")));
  });
});

describe("the voice that is chosen", () => {
  const { fetch } = globalThis;
  const { ALM_TOOLS_DIR } = process.env;
  afterEach(() => {
    globalThis.fetch = fetch;
    if (ALM_TOOLS_DIR === undefined) delete process.env.ALM_TOOLS_DIR;
    else process.env.ALM_TOOLS_DIR = ALM_TOOLS_DIR;
  });

  it("is never downloaded by getting ready, and says that it isn't there", async () => {
    process.env.ALM_TOOLS_DIR = folder;
    globalThis.fetch = () => assert.fail("It went to the network.");
    // On a computer with nothing to speak of. What a larger one gets is tested above.
    const [speaker, listener] = [new Speaker(), new Listener(undefined, () => chosenEar({ machine: { isApple: false } }))];
    await speaker.warm();
    await listener.warm();
    assert.deepEqual(await speaker.status(), { state: "missing", message: "eSpeak NG phonemizer isn't installed on this computer yet. Install it in Settings and try again." });
    assert.deepEqual(await listener.status(), { state: "missing", message: "Whisper, small isn't installed on this computer yet. Install it in Settings and try again." });
    await assert.rejects(speaker.speak({ text: "Hello.", voice: "af_heart", speed: 1 }), { name: "ModelMissing" });
    await assert.rejects(listener.hear(new Uint8Array(2)), { name: "ModelMissing" });
    assert.deepEqual(await readdir(folder), []);
    await skipLocalModels({ folder });
    assert.equal((await speaker.status()).state, "off");
    await assert.rejects(speaker.speak({ text: "Hello.", voice: "af_heart", speed: 1 }), /turned off/);
  });

  it("fails its job with what to do about it when it isn't there", async () => {
    process.env.ALM_TOOLS_DIR = folder;
    const [speaker, listener] = [new Speaker(), new Listener()];
    const http = { read: async () => new Uint8Array(2) };
    const ctx = { speaker, listener, http, library: { studio: async () => [] }, folder, projectId: null, lease: "", signal: new AbortController().signal } as unknown as JobContext;
    const say = () => voice.run(ctx, { text: "Hello.", voice: { engine: "scratch", voiceId: "af_heart", speed: 1 } });
    const hear = () => transcribe.run(ctx, { memoId: "m", from: 0, to: 1 });
    for (const work of [say, hear]) await assert.rejects(work(), { name: "JobError", message: /isn't installed on this computer yet\. Install it in Settings/ });
    await skipLocalModels({ folder });
    for (const work of [say, hear]) await assert.rejects(work(), { name: "JobError", message: /turned off on this computer/ });
  });

  it("decides what its sound may be used for", async () => {
    const speaker = new Speaker(new URL("./fake-voice.ts", import.meta.url), async () => {
      const entry = await resolveSelectedTts({ folder, platform: "mac-arm64" });
      return entry ? { state: "ready", plan: {}, entry } : { state: "off", message: "Off." };
    });
    after(() => speaker.close());
    /** Speaks a line the way the worker does, and returns the rights it gives the file. */
    const rightsOf = async (): Promise<unknown> => {
      let rights: unknown;
      const files = { upload: async (_path: string, facts: { rights: string }) => ((rights = facts.rights), "sound") };
      const ctx = { speaker, files, folder, projectId: null, writes: { edit: async () => undefined }, signal: new AbortController().signal } as unknown as JobContext;
      await voice.run(ctx, { text: "Hello.", voice: { engine: "scratch", voiceId: "af_heart", speed: 1 } });
      return rights;
    };
    assert.equal(await rightsOf(), "cleared");
    await choose({ tts: "os-voice" }, { folder, platform: "mac-arm64" });
    assert.equal(await rightsOf(), "temp");
    await skipLocalModels({ folder });
    await assert.rejects(rightsOf(), { name: "JobError", message: "Off." });
  });
});
