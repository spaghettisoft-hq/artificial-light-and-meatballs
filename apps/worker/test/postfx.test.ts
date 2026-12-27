// Effects on a take, from the question to the new take beside it: the real API, the real worker, the real FFmpeg.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { drifting, signFrame, type SignFilm } from "../../../engines/test/moving-sign.ts";
import { countFrames } from "../../../engines/media/proxy.ts";
import { probe } from "../../../engines/media/probe.ts";
import { ffmpeg } from "../../../engines/tool.ts";
import { buildFilm, newestOf } from "../../web/src/film/index.ts";
import { type DataOf, type Entity, type EntityOf, type FxNode, fxHashIn, type JobResults, newId, parseEntities, type PostFxResult, syncResponse } from "../../web/src/protocol/index.ts";
import type { JobContext } from "../src/job.ts";
import { postfx as postfxJob } from "../src/jobs/postfx.ts";
import { Writes } from "../src/writes.ts";
import { until } from "./fake-api.ts";
import { openStudio } from "./studio.ts";

const { at, http, library, files, projectId, patch, create, upload, derived, ask, run } = await openStudio(undefined, "produce=0");

let drawn = 0;
/** A clip that no other one is the same as. */
async function clip(name: string, facts: Partial<Parameters<typeof upload>[1]> & { silentOnly?: boolean } = {}): Promise<EntityOf<"asset">> {
  const path = at(`${name}.mp4`);
  await ffmpeg(["-f", "lavfi", "-i", `testsrc2=s=320x180:r=24:d=1.5,hue=h=${drawn++ * 20}`, "-f", "lavfi", "-i", "sine=f=440:d=1.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path]);
  return derived(await upload(path, { mime: "video/mp4", origin: "generated", ...facts }));
}
type Filmed = { scene: EntityOf<"scene">; shot: EntityOf<"shot">; take: EntityOf<"take">; asset: EntityOf<"asset"> };
async function filmed(name: string, facts: Parameters<typeof clip>[1] = {}, project = projectId): Promise<Filmed> {
  const asset = await clip(name, { projectId: project, ...facts });
  const scene = await create("scene", { order: "a0", title: name, status: "open", action: "She waits.", sound: "" }, newId(), project);
  const shot = await create("shot", { sceneId: scene.id, order: "a0", beatIds: [], title: name, camera: "", prompt: "", characterIds: [], params: {}, frames: 36 }, newId(), project);
  const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "She waits by the pot.", params: { seed: 4 }, referenceAssetIds: [], costCenticredits: 850, lines: [] };
  const take = await create("take", { shotId: shot.id, number: 1, assetId: asset.id, recipe, status: "ready", critic: { why: "It flickers.", fix: "postfx", frames: [6, 12] } }, newId(), project);
  return { scene, shot, take, asset };
}
const stackOn = (assetId: string, more: FxNode[] = [{ id: "warm", type: "grade", input: "take", exposure: 0.4, contrast: 1, saturation: 0.8 }]) => {
  const nodes: FxNode[] = [{ id: "take", type: "source", assetId }, ...more];
  return { version: 1, ref: { id: newId(), number: 1 }, nodes, output: nodes.at(-1)?.id ?? "take" };
};
function resultOf(job: DataOf<"job">): PostFxResult & { assetId: string } {
  assert.equal(job.status, "succeeded", job.error);
  assert.equal(job.paid, undefined);
  const result = job.result as JobResults["postfx"];
  assert(result.assetId, JSON.stringify(result));
  return { ...result, assetId: result.assetId };
}
const takesOf = async (shot: EntityOf<"shot">): Promise<EntityOf<"take">[]> => (await library.project(shot.projectId ?? "")).filter((one): one is EntityOf<"take"> => one.kind === "take" && one.data.shotId === shot.id).sort((a, b) => a.data.number - b.data.number);
const now = async <K extends "take" | "scene" | "shot" | "cut">(one: EntityOf<K>): Promise<EntityOf<K>> => (await library.find(one.kind as K, one.id, one.projectId)) ?? assert.fail("It is gone.");
const assetOf = async (id: string): Promise<DataOf<"asset">> => (await library.find("asset", id, null))?.data ?? assert.fail("There is no such file.");

it("makes one more take, and leaves the one it was made from exactly as it was", async () => {
  const { shot, take, asset } = await filmed("pot");
  const stack = stackOn(asset.id);
  const id = newId();
  const input = { stack, range: [6, 12], takeId: take.id, shotId: shot.id };
  const result = resultOf(await run("postfx", input, { id }));
  const [first, second, ...others] = await takesOf(shot);
  assert.deepEqual([first, others], [take, []]);
  assert(second);
  assert.equal(second.id, result.newTakeId);
  const { postfx, ...params } = second.data.recipe.params;
  assert.deepEqual([second.data.number, second.data.status, second.data.assetId, second.data.jobId, second.data.critic], [2, "ready", result.assetId, id, undefined]);
  // It says the same words, was asked for with the same ones, and cost nothing more.
  assert.deepEqual({ ...second.data.recipe, params }, { ...take.data.recipe, costCenticredits: 0 });
  assert.deepEqual(postfx, { from: take.id, stack: stack.ref, hash: result.fxStackHash, ...(result.usedCpuFallback && { usedCpuFallback: true }) });
  const made = await assetOf(result.assetId);
  assert.deepEqual([made.madeFrom, made.origin, made.rights, made.workspace, made.silentOnly, made.photoOfPerson, fxHashIn(made.tags)], [[asset.id], "render", "cleared", "studio", false, undefined, result.fxStackHash]);
  const path = await files.download(made.sha256, made.mime);
  assert.deepEqual([await countFrames(path), (await probe(path)).hasSound], [36, true]);
  assert.equal(newestOf(await takesOf(shot))?.id, second.id, "Nobody picked one, so the film plays the new one.");
  // Asked again, it is the same job, and nobody was asked for money.
  assert.deepEqual(resultOf(await run("postfx", input, { id })), result);
  assert.equal((await takesOf(shot)).length, 2);
  const { entities } = await http.json(syncResponse, `/api/sync?scope=project&project=${projectId}`);
  assert.deepEqual(parseEntities(entities).filter(({ kind }) => kind === "approval"), []);
});

it("changes nothing in a scene that he approved, or in what he picked, until he picks the new one", async () => {
  const { scene, shot, take, asset } = await filmed("approved");
  await patch(scene, { status: "approved" });
  const approved = await now(scene);
  const { newTakeId } = resultOf(await run("postfx", { stack: stackOn(asset.id), takeId: take.id }));
  const takes = await takesOf(shot);
  assert.deepEqual([await now(scene), await now(shot), takes[0]], [approved, shot, take]);
  assert.equal(newestOf(takes)?.id, take.id, "The film plays what he approved.");
  assert.deepEqual([takes[1]?.id, (takes[1]?.data.recipe.params.postfx as { waits?: boolean }).waits], [newTakeId, true]);
  // Also when he turns the first one down: this one is only ever his to pick.
  assert.equal(newestOf(takes.slice(1)), undefined);
  assert.match(takes[1]?.data.critic?.why ?? "", /^Take 1 with effects\. The scene is approved/);

  const picked = await filmed("picked");
  await patch(picked.take, { status: "picked" });
  await patch(picked.shot, { pickedTakeId: picked.take.id });
  await run("postfx", { stack: stackOn(picked.asset.id), takeId: picked.take.id });
  assert.equal((await now(picked.shot)).data.pickedTakeId, picked.take.id);
});

it("never takes the place of a frame that he approved, when the shot has no take", async () => {
  for (const kind of ["clip", "still"] as const) {
    await ffmpeg(["-f", "lavfi", "-i", `color=${kind === "clip" ? "navy" : "olive"}:s=320x180`, "-frames:v", "1", at(`frame-${kind}.png`)]);
    const frame = (await derived(await upload(at(`frame-${kind}.png`), { mime: "image/png", projectId: null }))).id;
    const source = kind === "clip" ? (await clip("spare", { projectId: null })).id : frame;
    const film = newId();
    await create("project", { type: "commercial", title: kind, stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, film);
    const scene = await create("scene", { order: "a0", title: kind, status: "approved", action: "She waits.", sound: "", frameAssetId: frame }, newId(), film);
    const shot = await create("shot", { sceneId: scene.id, order: "a0", beatIds: [], title: kind, camera: "", prompt: "", characterIds: [], params: {}, frames: 36 }, newId(), film);
    const plays = async () => {
      const all = (await library.project(film)).filter((one): one is Entity => one.projectId === film || one.kind === "project" || one.kind === "asset");
      const picture = buildFilm(all, { projectId: film }).segments[0]?.picture;
      return picture && "assetId" in picture ? picture.assetId : picture?.type;
    };
    assert.equal(await plays(), frame);
    const { newTakeId, assetId } = resultOf(await run("postfx", { stack: stackOn(source), shotId: shot.id }, { project: film }));
    await derived(assetId);
    const [take, ...others] = await takesOf(shot);
    assert(take && others.length === 0 && take.id === newTakeId);
    assert.equal(await plays(), frame, `The film still plays the frame, and not the ${kind}.`);
    await patch(take, { status: "picked" });
    await patch(shot, { pickedTakeId: take.id });
    assert.equal(await plays(), assetId, "Once he picks it, it plays.");
  }
});

it("keeps what a private film made apart from the same bytes in the studio, and changes nothing there", async () => {
  const stack = stackOn((await clip("same", { projectId: null })).id);
  const first = resultOf(await run("postfx", { stack }));
  const bytes = await assetOf(first.assetId);
  // The very same file is in the library of the whole studio as well, cleared and with tags of its own.
  const plain = await upload(await files.download(bytes.sha256, bytes.mime), { mime: "video/mp4", projectId: null, name: "Mine.mp4" });
  const theirs = await derived(plain);
  assert.equal(theirs.projectId, null);
  const film = newId();
  await create("project", { type: "commercial", title: "Ours", stage: "board", workspace: "private", fps: 24, aspect: "16:9", archived: false }, film);
  const ours = resultOf(await run("postfx", { stack }, { project: film }));
  const again = resultOf(await run("postfx", { stack: { ...stack, ref: { id: newId(), number: 2 } } }, { project: film }));
  const [made, home] = [await assetOf(ours.assetId), (await library.find("asset", ours.assetId, null))?.projectId];
  assert.deepEqual([made.sha256, made.workspace, home, again.assetId], [bytes.sha256, "private", film, ours.assetId]);
  assert(new Set([first.assetId, plain, ours.assetId]).size === 3);
  assert.deepEqual(await library.find("asset", plain, null), theirs, "Nobody touched the studio's.");
  assert.equal((await assetOf(first.assetId)).workspace, "studio");
});

it("passes on every rule of what it was made from", async () => {
  const strict = await clip("strict", { rights: "temp", workspace: "private", silentOnly: true });
  const photo = await clip("photo");
  await patch(photo, { photoOfPerson: true });
  const { shot, take, asset } = await filmed("rules");
  const more = (over: string): FxNode[] => [{ id: "over", type: "source", assetId: over }, { id: "both", type: "blend", input: "take", over: "over", mode: "screen", amount: 0.5 }];
  const one = await assetOf(resultOf(await run("postfx", { stack: stackOn(asset.id, more(strict.id)), takeId: take.id })).assetId);
  assert.deepEqual([one.rights, one.workspace, one.silentOnly, one.photoOfPerson, one.madeFrom], ["temp", "private", true, undefined, [asset.id, strict.id]]);
  const two = await assetOf(resultOf(await run("postfx", { stack: stackOn(asset.id, more(photo.id)), shotId: shot.id })).assetId);
  assert.deepEqual([two.rights, two.workspace, two.silentOnly, two.photoOfPerson], ["cleared", "studio", false, true]);
  // A clip that is only shown silent goes in as its silent copy, and comes out without a sound.
  const quiet = resultOf(await run("postfx", { stack: stackOn(strict.id) }));
  assert.equal(quiet.newTakeId, undefined);
  const copy = await until(async () => (await assetOf(quiet.assetId)).derived.proxy, "its silent copy");
  assert.equal((await probe(await files.download(copy, "video/mp4"))).hasSound, false);

  const film = newId();
  await create("project", { type: "commercial", title: "Ours", stage: "board", workspace: "private", fps: 24, aspect: "16:9", archived: false }, film);
  const ours = await filmed("ours", { workspace: "private" }, film);
  assert.equal((await assetOf(resultOf(await run("postfx", { stack: stackOn(ours.asset.id), takeId: ours.take.id }, { project: film })).assetId)).workspace, "private");

  await patch(photo, { rights: "blocked" });
  const refused = await run("postfx", { stack: stackOn(asset.id, more(photo.id)) });
  assert.deepEqual([refused.status, /can't be used/.test(refused.error ?? "")], ["failed", true]);
});

it("makes something to look at that is no take, and names the frames where it lost a logo", async () => {
  const { shot, take, asset } = await filmed("wipe");
  const wipe = resultOf(await run("postfx", { stack: stackOn(asset.id), range: [6, 18], preview: "splitWipe", takeId: take.id }));
  assert.deepEqual([wipe.previewAssetId, wipe.newTakeId, (await takesOf(shot)).length], [wipe.assetId, undefined, 1]);
  const shown = await assetOf(wipe.assetId);
  assert.deepEqual([await countFrames(await files.download(shown.sha256, shown.mime)), fxHashIn(shown.tags)], [12, undefined]);

  // Something is in front of all of it from frame 8 on.
  const film: SignFilm = { width: 480, height: 270, frames: 14, place: drifting, hand: (frame) => (frame >= 8 ? { x: 0.05, y: 0.05, w: 0.9, h: 0.9 } : undefined) };
  await ffmpeg(["-f", "rawvideo", "-pix_fmt", "rgba", "-video_size", "480x270", "-framerate", "24", "-i", "pipe:0", "-c:v", "libx264", "-crf", "10", "-pix_fmt", "yuv420p", at("sign.mp4")], {
    feed: async (write) => {
      for (let frame = 0; frame < film.frames; frame++) await write(signFrame(film, frame).data);
    },
  });
  const sign = await derived(await upload(at("sign.mp4"), { mime: "video/mp4" }));
  await ffmpeg(["-f", "lavfi", "-i", "color=red:s=64x32", "-frames:v", "1", at("logo.png")]);
  const logo = await upload(at("logo.png"), { mime: "image/png" });
  const before = (await library.studio()).filter(({ kind }) => kind === "asset").length;
  const corners = drifting(2).map(([x, y]) => [x, y]) as never;
  const repair: FxNode = { id: "logo", type: "logoRepair", input: "take", assetId: logo, pins: [{ frame: 2, corners }], shading: 1, blur: 1, grain: 1 };
  const lost = await run("postfx", { stack: stackOn(sign.id, [repair]), shotId: shot.id });
  assert.equal(lost.status, "succeeded", lost.error);
  const { fxStackHash, ...rest } = lost.result as PostFxResult;
  assert.match(fxStackHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(rest, { lowConfidenceFrames: [8, 9, 10, 11, 12, 13] });
  assert.deepEqual([(await takesOf(shot)).length, (await library.studio()).filter(({ kind }) => kind === "asset").length], [1, before], "Nothing was made.");
});

it("leaves a cut alone, and only works on what is in it", async () => {
  const { asset } = await filmed("cut");
  const other = await clip("another");
  const section = { id: "s1", type: "clip" as const, assetId: asset.id, in: 0, frames: 24, fit: "cover" as const, muted: false };
  const cut = await create("cut", { name: "Cut", number: 1, status: "draft", sections: [section], mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -16 }, format: { width: 1280, height: 720, fps: 24 }, basis: {} });
  const { newTakeId } = resultOf(await run("postfx", { stack: stackOn(asset.id), cutId: cut.id, sectionId: "s1" }));
  assert.equal(newTakeId, undefined);
  assert.deepEqual(await now(cut), cut);
  for (const [input, why] of [
    [{ stack: stackOn(other.id), cutId: cut.id, sectionId: "s1" }, /shows another clip/],
    [{ stack: stackOn(asset.id), cutId: cut.id, sectionId: "gone" }, /isn't in the cut any more/],
    [{ stack: stackOn(asset.id), range: [30, 60] }, /has 36 frames/],
    [{ stack: stackOn(asset.id, [{ id: "own", type: "wgsl", input: "take", source: "@fragment fn main() -> @location(0) vec4f { while (true) {} return vec4f(1.0); }" }]) }, /Line 1 of the shader/],
  ] as const) {
    const job = await run("postfx", input);
    assert.equal(job.status, "failed");
    assert.match(job.error ?? "", why);
  }
});

it("does nothing twice when a worker dies after the take, and stops when somebody cancels", async () => {
  const { shot, take, asset } = await filmed("again");
  const stack = stackOn(asset.id);
  const id = newId();
  const result = resultOf(await run("postfx", { stack, takeId: take.id }, { id }));
  const folder = await mkdtemp(join(at(""), "again-"));
  const signal = new AbortController().signal;
  // The same job on its second try, with nothing to draw with.
  const context = { library, http, files: undefined, writes: new Writes(library, id, {}), jobId: id, attempt: 2, projectId, folder, signal, progress: () => undefined } as unknown as JobContext;
  assert.deepEqual(await postfxJob.run(context, { stack, takeId: take.id }), result);
  // Whatever became of the clip in the cut meanwhile. What it asks for is still what it made.
  assert.deepEqual(await postfxJob.run(context, { stack, takeId: take.id, cutId: newId(), sectionId: "gone" }), result);
  await assert.rejects(postfxJob.run(context, { stack: stackOn(asset.id, []), takeId: take.id, cutId: newId(), sectionId: "gone" }), /isn't in the cut any more/);
  assert.equal((await takesOf(shot)).length, 2);

  const slow: FxNode[] = Array.from({ length: 24 }, (_, index) => ({ id: `n${index}`, type: "steamSoften", input: index === 0 ? "take" : `n${index - 1}`, amount: 0.5, scale: 0.1, seed: index }));
  const job = newId();
  const asked = await ask("postfx", { stack: stackOn(asset.id, slow), takeId: take.id }, { id: job });
  await asked.started();
  await http.send(`/api/jobs/${job}/cancel`, { method: "POST", json: {} });
  assert.equal((await asked.ended()).status, "cancelled");
  // The next one gets its turn, so nothing of that one is left.
  resultOf(await run("postfx", { stack: stackOn(asset.id, [{ id: "dark", type: "vignette", input: "take", amount: 0.5 }]) }));
  assert.equal((await takesOf(shot)).length, 2);
});
