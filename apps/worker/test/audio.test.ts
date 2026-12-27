// Sound on this computer from the question to the file: the real API, the real worker and the real FFmpeg. Only the models are stand-ins,
// each a program that speaks ALM's protocol. Nothing here is downloaded, and nobody outside is ever asked.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { probe } from "../../../engines/media/probe.ts";
import { ffmpeg } from "../../../engines/tool.ts";
import { loadCatalog } from "../../../engines/tools/catalog.ts";
import { install } from "../../../engines/tools/install.ts";
import { choose } from "../../../engines/tools/select.ts";
import { type AudioResult, type EntityOf, newId, type Provenance } from "../../web/src/protocol/index.ts";
import { Refused } from "../src/http.ts";
import type { JobContext } from "../src/job.ts";
import { sourceOf } from "../src/jobs/sources.ts";
import { Library } from "../src/library.ts";
import { openStudio } from "./studio.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-sound-"));
after(() => rm(folder, { recursive: true, force: true }));
const RUNNER = fileURLToPath(new URL("../../../engines/test/fake-runner.mjs", import.meta.url));
const log = join(folder, "log");
const seed = { type: "integer", title: "Seed", minimum: 0 };
const reference = { type: "string", title: "Sounds like", format: "asset" };
const MODELS = [
  { kind: "tts", adapter: "mlx-audio", voices: { ann: "Ann" }, controls: { emotion: { type: "string", title: "Emotion", enum: ["sad"] }, seed, referenceAudio: reference, swing: { type: "number", title: "Swing" }, pace: { type: "number", title: "Pace", default: 2 }, tags: { type: "array", title: "Sounds", items: { type: "string" }, default: ["breath"] } }, outputRights: "cleared" },
  { kind: "music", adapter: "ace-step", controls: { bpm: { type: "integer", title: "Beats a minute", minimum: 40, maximum: 220 }, durationTarget: { type: "number", title: "Length", minimum: 1, maximum: 30 }, seed }, outputRights: "cleared" },
  { kind: "sfx_text", adapter: "moss-sfx", controls: { referenceAudio: reference }, outputRights: "temp" },
  { kind: "lipsync", adapter: "musetalk", outputRights: "cleared" },
].map((one) => ({ id: `my-${one.kind.replace("_", "-")}`, version: "1", name: "Stand-in", files: [{ path: "config.json", file: join(folder, "weights") }], ...one }));

// Before the studio starts, because its worker looks here.
process.env.ALM_TOOLS_DIR = folder;
await writeFile(join(folder, "weights"), "weights");
await writeFile(join(folder, "custom-models.json"), JSON.stringify({ version: 1, models: MODELS }));
const { entries, problems } = await loadCatalog({ folder });
assert.deepEqual(problems, []);
for (const { id, kind, adapter } of MODELS) {
  await install(entries.find((one) => one.id === id)!, { folder, freeBytes: async () => 1e12 });
  await choose({ [kind]: id }, { folder });
  await mkdir(join(folder, "packs", adapter), { recursive: true });
  await writeFile(join(folder, "packs", adapter, "pack.json"), JSON.stringify({ version: 1, command: [process.execPath, RUNNER, "--log", log] }));
}

const { at, http, library, files, projectId, create, upload, derived, ask, asOwner, run, patch, change } = await openStudio(undefined, "produce=0");
const secret = newId();
await create("project", { type: "commercial", title: "Ours", stage: "board", workspace: "private", fps: 24, aspect: "16:9", archived: false }, secret);

const requests = async (): Promise<Record<string, unknown>[]> => (await readFile(log, "utf8")).trim().split("\n").map((line) => JSON.parse(line)).filter(({ op }) => op === "run").map(({ request }) => request);
const assetOf = async (id: string | undefined, project: string | null = null): Promise<EntityOf<"asset">> => {
  const asset = await library.find("asset", id ?? "", project);
  assert(asset);
  return asset;
};
type Made = { assetId: string; provenance?: Provenance };
const make = async (input: object, project: string | null = projectId): Promise<Made> => {
  const job = await run("audio", input, { project });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal(job.paid, undefined);
  return job.result as Made;
};
let pitch = 200;
/** A recording that is the same as no other one. */
const recording = async (name: string, facts: Parameters<typeof upload>[1] extends infer T ? Partial<T> : never = {}): Promise<string> => {
  const path = at(`${name}.wav`);
  await ffmpeg(["-f", "lavfi", "-i", `sine=f=${(pitch += 7)}:d=2`, path]);
  return (await derived(await upload(path, { mime: "audio/wav", ...facts }))).id;
};
const clip = async (name: string, facts: object = {}): Promise<string> => {
  const path = at(`${name}.mp4`);
  await ffmpeg(["-f", "lavfi", "-i", `testsrc2=s=160x90:r=24:d=1,hue=h=${(pitch += 7)}`, "-f", "lavfi", "-i", "sine=f=440:d=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path]);
  return (await derived(await upload(path, { mime: "video/mp4", ...facts }))).id;
};
const heart = { engine: "scratch", voiceId: "af_heart", speed: 1 };

it("makes music and sounds here, for nothing, and says what made them and what they may be used for", async () => {
  const { assetId, provenance } = await make({ does: "music", prompt: "A march for one tuba", controls: { bpm: 100, durationTarget: 6, seed: 4 } });
  assert.deepEqual({ ...provenance, modelHash: "" }, { modelId: "my-music", modelHash: "", adapter: "ace-step", seed: 4, rights: "cleared", durationMs: 6000 });
  const { data, projectId: home } = await assetOf(assetId);
  assert.deepEqual([home, data.name, data.origin, data.rights, data.workspace, data.durationMs, data.tags, data.madeFrom], [projectId, "A march for one tuba.wav", "generated", "cleared", "studio", 6000, ["music"], undefined]);

  // Its beats are found like anybody's, and a little faster it has them closer together.
  const beats = (await run("audio", { does: "beats", assetId })).result as Extract<AudioResult, { bpm: number }>;
  assert(Math.abs(beats.bpm - 100) < 1 && beats.confidence > 0.5, JSON.stringify(beats));
  const { assetId: faster } = await make({ does: "tempo", assetId, tempo: 1.03 });
  const quick = await assetOf(faster);
  assert.deepEqual([quick.data.name, quick.data.rights, quick.data.madeFrom], ["A march for one tuba (+3%).wav", "cleared", [assetId]]);
  assert(Math.abs((quick.data.durationMs ?? 0) - 6000 / 1.03) < 60);

  // What a model lets nobody use in public stays out of it.
  const slam = await make({ does: "sfx_text", prompt: "A door slams" }, secret);
  const { data: door } = await assetOf(slam.assetId);
  assert.deepEqual([door.rights, door.workspace, door.tags], ["temp", "private", ["sound effect"]]);
});

it("says a line with all of its direction, in a voice that only this model has", async () => {
  const sceneId = newId();
  await create("scene", { order: "a0", title: "", status: "open", action: "", sound: "" }, sceneId);
  const beat = await create("beat", { sceneId, order: "a0", speaker: "Ann", line: "You came back.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
  const said = await run("voice", { beatId: beat.id, text: beat.data.line, voice: { ...heart, voiceId: "ann" }, emotion: "sad", stylePrompt: "close to tears", seed: 3, controls: { swing: 0.5 } });
  assert.equal(said.status, "succeeded", said.error);
  const { assetId, provenance } = said.result as Made;
  assert.deepEqual([provenance?.modelId, provenance?.seed, provenance?.rights], ["my-tts", 3, "cleared"]);
  assert.equal((await library.find("beat", beat.id, projectId))?.data.voiceAssetId, assetId);
  // This model knows no `stylePrompt`, and that is no reason to leave the line silent. What nobody touched is what the model starts with.
  assert.deepEqual((await requests()).at(-1), { text: "You came back.", voice: "Ann", speed: 1, emotion: "sad", seed: 3, tags: ["breath"], controls: { pace: 2, swing: 0.5 } });

  const wrong = await run("voice", { text: "Hm.", voice: heart, emotion: "furious" });
  assert.match(wrong.error ?? "", /Emotion: It is one of sad/);
  const odd = await run("voice", { text: "Hm.", voice: heart, controls: { sparkle: 1 } });
  assert.match(odd.error ?? "", /no control called sparkle/);
  assert.match((await run("voice", { text: "Hm.", voice: { ...heart, voiceId: "nobody" } })).error ?? "", /no scratch voice called nobody/);
});

it("copies a voice with a yes, remembers whose it was, and is no freer than that", async () => {
  const ann = await recording("ann", { rights: "temp" });
  const line = { text: "It is me.", voice: heart, referenceAudio: ann };
  for (const input of [line, { ...line, consentVerified: false }]) {
    await assert.rejects(run("voice", input), (error) => error instanceof Refused && JSON.stringify(error.body).includes("needs_consent"));
  }
  // Whoever starts this isn't the director, so their yes is worth nothing.
  await assert.rejects(run("voice", { ...line, consentVerified: true }), (error) => error instanceof Refused && JSON.stringify(error.body).includes("needs_owner"));
  const { status, result, error } = await asOwner("voice", { ...line, consentVerified: true }, projectId);
  assert.equal(status, "succeeded", error);
  const { data } = await assetOf((result as Made).assetId);
  assert.deepEqual([data.madeFrom, data.rights], [[ann], "temp"]);
  const { referenceAudio, ...rest } = (await requests()).at(-1) ?? {};
  assert.match(String(referenceAudio), /reference\.wav$/);
  assert.deepEqual(rest, { text: "It is me.", speed: 1, voice: "Ann", tags: ["breath"], controls: { pace: 2 } });

  const own = await recording("own", { workspace: "private", projectId: secret });
  const inside = await asOwner("voice", { ...line, referenceAudio: own, consentVerified: true }, secret);
  assert.equal((await assetOf((inside.result as Made).assetId)).data.workspace, "private");
  // Another film's, and a sound that somebody blocked.
  for (const id of [own, await recording("blocked", { rights: "blocked" })]) {
    await assert.rejects(asOwner("voice", { ...line, referenceAudio: id, consentVerified: true }, projectId), /bad_reference/);
    await assert.rejects(asOwner("audio", { does: "sfx_text", prompt: "Hum", controls: { referenceAudio: id }, consentVerified: true }, projectId), /bad_reference/);
  }
});

it("moves lips in a new clip, and never in one that lost its sound", async () => {
  const [film, words] = [await clip("face"), await recording("words", { rights: "temp" })];
  const before = await assetOf(film);
  const { assetId, provenance } = await make({ does: "lipsync", videoAssetId: film, audioAssetId: words });
  const { data } = await assetOf(assetId);
  assert.deepEqual([data.name, data.media, data.rights, data.madeFrom, data.origin], ["face (lip-sync).mp4", "video", "temp", [film, words], "render"]);
  assert.equal(provenance?.modelId, "my-lipsync");
  assert((await probe(await files.download(data.sha256, data.mime))).picture);
  assert.deepEqual((await assetOf(film)).data, before.data, "The clip stays as it was.");
  const silent = await clip("holiday", { silentOnly: true });
  await assert.rejects(asOwner("audio", { does: "lipsync", videoAssetId: silent, audioAssetId: words, consentVerified: true }, projectId), /without its sound/);
});

it("hands on what holds for anything that a sound was made from, and whoever is in it", async () => {
  const photo = await clip("somebody", { rights: "temp" });
  await patch(await assetOf(photo), { photoOfPerson: true });
  const cutOut = await recording("cut out", { rights: "cleared", madeFrom: [photo] });
  const said = await asOwner("voice", { text: "It is still me.", voice: heart, referenceAudio: cutOut, consentVerified: true }, projectId);
  assert.equal(said.status, "succeeded", said.error);
  const copy = await assetOf((said.result as Made).assetId);
  // The stand-in sounds the same for everybody, so this file is made from the ones before as well.
  assert.deepEqual([copy.data.rights, copy.data.photoOfPerson, copy.data.madeFrom?.includes(cutOut), copy.data.workspace], ["temp", true, true, "studio"]);
  const { data: quick } = await assetOf((await make({ does: "tempo", assetId: cutOut, tempo: 1.01 })).assetId);
  assert.deepEqual([quick.rights, quick.photoOfPerson, quick.madeFrom], ["temp", true, [cutOut]]);
});

it("asks the server's questions again by itself, however far back the answer is", async () => {
  const ctx = (project: string) => ({ library, projectId: project, signal: AbortSignal.timeout(60_000) }) as unknown as JobContext;
  const film = async (project: string) => library.find("project", project, null);
  const usable = async (id: string, project = projectId) => sourceOf(ctx(project), id, "sound", await film(project));
  const twiceRemoved = async (name: string, from: string) => recording(`${name} of it`, { madeFrom: [await recording(name, { madeFrom: [from] })] });

  const silent = await clip("quiet holiday", { silentOnly: true });
  await assert.rejects(usable(await twiceRemoved("hum", silent)), { name: "JobError", message: /quiet holiday.* may only be used without its sound/ });

  const taken = await recording("taken");
  const fromTaken = await twiceRemoved("sample", taken);
  assert.equal((await usable(fromTaken)).behind.length, 2);
  await patch(await assetOf(taken), { rights: "blocked" });
  await assert.rejects(usable(fromTaken), /taken.* is blocked/);
  // Deleting it doesn't take it out of what was made from it, also for a worker that starts only now.
  const gone = await assetOf(taken);
  await change("Deleted a file", [{ op: "delete", id: taken, baseRev: gone.rev }]);
  await assert.rejects(usable(fromTaken), /taken.* is blocked/);
  const fresh = { ...ctx(projectId), library: new Library(http) };
  await assert.rejects(sourceOf(fresh, fromTaken, "sound", await film(projectId)), /taken.* is blocked/);

  const own = await recording("mine alone", { workspace: "private", projectId: secret });
  await assert.rejects(usable(own), /isn't in this film/);
  assert.equal((await usable(own, secret)).asset.workspace, "private");
  // One that the whole studio has, and a film that isn't private.
  const everywhere = await recording("mine everywhere", { workspace: "private", projectId: null });
  await assert.rejects(usable(everywhere), /Private workspace/);
  for (const input of [{ does: "beats", assetId: everywhere }, { does: "tempo", assetId: everywhere, tempo: 1.01 }]) await assert.rejects(run("audio", input), /Private workspace/);
  assert.equal((await run("audio", { does: "beats", assetId: everywhere }, { project: secret })).status, "succeeded");
  assert.equal((await assetOf((await make({ does: "tempo", assetId: everywhere, tempo: 1.01 }, secret)).assetId)).data.workspace, "private");
});

it("saves nothing once somebody blocks what is behind it while the model is at it", async () => {
  const first = await recording("first");
  const second = await recording("second", { madeFrom: [first] });
  const going = asOwner("audio", { does: "sfx_text", prompt: "linger", controls: { referenceAudio: second }, consentVerified: true }, projectId);
  for (const end = performance.now() + 20_000; !(await requests()).some(({ prompt }) => prompt === "linger"); await sleep(20)) assert(performance.now() < end);
  await patch(await assetOf(first), { rights: "blocked" });
  const { status, error } = await going;
  assert.equal(status, "failed");
  assert.match(error ?? "", /first.* is blocked/);
  const made = (await library.studio()).concat(await library.project(projectId)).filter((one) => one.kind === "asset" && one.data.madeFrom?.includes(second));
  assert.deepEqual(made, []);
});

it("fails with a sentence when a model does, and the next one works", async () => {
  for (const [prompt, why] of [["crash", /Stand-in stopped by itself/], ["full", /ran out of memory/]] as const) {
    const job = await run("audio", { does: "music", prompt });
    assert.equal(job.status, "failed");
    assert.match(job.error ?? "", why);
  }
  await make({ does: "music", prompt: "fine" });
  const id = newId();
  const going = await ask("audio", { does: "music", prompt: "hang" }, { id });
  await going.started();
  await http.send(`/api/jobs/${id}/cancel`, { method: "POST", json: {} });
  assert.equal((await going.ended()).status, "cancelled");
  await make({ does: "music", prompt: "fine again" });
});

it("never buys anything, whatever it is asked", async () => {
  const music = { does: "music", prompt: "A march" };
  for (const more of [{ provider: "elevenlabs" }, { engine: "higgsfield" }, { costCenticredits: 40 }, { controls: { provider: "elevenlabs" } }, { recipe: { provider: "fal" } }]) {
    await assert.rejects(run("audio", { ...music, ...more }), (error) => error instanceof Refused && JSON.stringify(error.body).includes("needs_approval"), JSON.stringify(more));
  }
  await assert.rejects(run("voice", { text: "Hi.", voice: { ...heart, engine: "elevenlabs" }, emotion: "sad" }), Refused);
});
