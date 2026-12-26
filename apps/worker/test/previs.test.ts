// A shot in rough 3D, from the question to the clip on its scene: the real API, the real worker, the real browser.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { mkdtemp, readdir } from "node:fs/promises";
import { join } from "node:path";
import { after, it } from "node:test";
import { probe } from "../../../engines/media/probe.ts";
import { isGroupLeft, watchPrograms } from "../../../engines/process.ts";
import { ffmpeg, ffprobe } from "../../../engines/tool.ts";
import { type DataOf, type EntityOf, type JobResults, newId, parseEntities, previsMark, type PrevisSpec, syncResponse } from "../../web/src/protocol/index.ts";
import { until } from "./fake-api.ts";
import type { JobContext } from "../src/job.ts";
import { previs as previsJob } from "../src/jobs/previs.ts";
import { Writes } from "../src/writes.ts";
import { openStudio } from "./studio.ts";

const browsers: ChildProcess[] = [];
const { api, at, http, library, files, projectId, patch, create, upload, ask, run } = await openStudio(undefined, "produce=0");
watchPrograms((child, isGroup) => isGroup && browsers.push(child));
after(() => watchPrograms(undefined));

const shotOf = (frames: number, more: Partial<PrevisSpec> = {}): PrevisSpec => ({
  version: 1,
  shot: { width: 320, height: 180, fps: 24, frames, framing: { size: "MS", lens: 35, move: "pushIn" } },
  assets: [{ id: "hero", name: "Karen", source: { type: "mannequin", motion: "idle" }, position: [0, 0, 0] }],
  ...more,
});
const sceneIn = (project: string, previs?: DataOf<"scene">["previs"]): Promise<EntityOf<"scene">> =>
  create("scene", { order: "a0", title: "Kitchen", status: "open", action: "She waits.", sound: "", ...(previs && { previs }) }, newId(), project);
const now = async (scene: EntityOf<"scene">): Promise<EntityOf<"scene">> => (await library.find("scene", scene.id, scene.projectId)) ?? assert.fail("The scene is gone.");
const resultOf = (job: DataOf<"job">): JobResults["previs"] => {
  assert.equal(job.status, "succeeded", job.error);
  assert.equal(job.paid, undefined);
  return job.result as JobResults["previs"];
};
/** Long enough for concurrent edits while running, short enough for CPU software GL in CI. */
const LONG = 180;

for (const workspace of ["studio", "private"] as const) {
  it(`films a scene of a ${workspace} film for nothing, and puts everything on it`, async () => {
    const film = workspace === "studio" ? projectId : newId();
    if (film !== projectId) await create("project", { type: "commercial", title: "Ours", stage: "board", workspace, fps: 24, aspect: "16:9", archived: false }, film);
    const spec = shotOf(30);
    const scene = await sceneIn(film, { mode: "previs-3d", spec });
    const id = newId();
    const input = { spec, sceneId: scene.id, passes: ["clay", "depth"], keyframeFrames: [0, 29] };
    const result = resultOf(await run("previs", input, { id, project: film }));
    const { assetId, clayAssetId, depthAssetId, keyframeAssetIds = [] } = result;
    assert(clayAssetId && depthAssetId);
    for (const clip of [assetId, clayAssetId, depthAssetId]) {
      const { data } = (await library.find("asset", clip, null)) ?? assert.fail();
      assert.deepEqual([data.media, data.mime, data.origin, data.rights, data.workspace], ["video", "video/mp4", "render", "cleared", workspace]);
      const { streams } = (await ffprobe(["-count_frames", "-show_streams", await files.download(data.sha256, data.mime)])) as { streams: Record<string, string>[] };
      assert.deepEqual(streams.map(({ codec_name, profile, pix_fmt, nb_read_frames }) => [codec_name, profile, pix_fmt, nb_read_frames]), [["h264", "High", "yuv420p", "30"]]);
    }
    assert.equal(keyframeAssetIds.length, 2);
    for (const still of keyframeAssetIds) {
      const { data } = (await library.find("asset", still, null)) ?? assert.fail();
      const { picture } = await probe(await files.download(data.sha256, data.mime));
      assert.deepEqual([data.media, picture?.width, picture?.height], ["image", 320, 180]);
    }
    const after = await now(scene);
    assert.deepEqual(after.data, { ...scene.data, previs: { mode: "previs-3d", spec, ...result, keyframeFrames: [0, 29], mark: previsMark(spec) } });
    // Asked again, it is the same job. Nothing is filmed twice and nobody was asked for money.
    assert.deepEqual(resultOf(await run("previs", input, { id, project: film })), result);
    assert.equal((await now(scene)).rev, after.rev);
    const { entities } = await http.json(syncResponse, `/api/sync?scope=project&project=${film}`);
    assert.deepEqual(parseEntities(entities).filter(({ kind }) => kind === "approval" || kind === "take"), []);
    assert.equal(await until(async () => (await library.find("asset", assetId, null))?.data.frames, "its own small copy"), 30);
  });
}

it("lies ready on a scene that was never in 3D, and changes nothing about the film", async () => {
  const scene = await sceneIn(projectId);
  const { assetId } = resultOf(await run("previs", { spec: shotOf(4), sceneId: scene.id }));
  const { previs } = (await now(scene)).data;
  assert.deepEqual([previs?.mode, previs?.assetId, previs?.diagnostics], ["keyframe", assetId, []]);
  // Without a scene it is only a file.
  const alone = resultOf(await run("previs", { spec: shotOf(4) }));
  assert.deepEqual(Object.keys(alone).filter((name) => name !== "usedSoftwareGl").sort(), ["assetId", "diagnostics"]);
});

it("never touches a scene that he approved meanwhile, or whose shot is another by now", async () => {
  const spec = shotOf(LONG);
  const other = shotOf(LONG, { shot: { ...spec.shot, framing: { size: "CU" } } });
  const changes: ((scene: EntityOf<"scene">) => Promise<void>)[] = [
    (scene) => patch(scene, { status: "approved" }),
    (scene) => patch(scene, { previs: { mode: "previs-3d", spec: other } }),
    // He took it back.
    (scene) => patch(scene, { previs: null }),
  ];
  for (const change of changes) {
    const scene = await sceneIn(projectId, { mode: "previs-3d", spec });
    const job = await ask("previs", { spec, sceneId: scene.id });
    await job.started();
    await change(scene);
    const after = await now(scene);
    const { assetId } = resultOf(await job.ended());
    assert.deepEqual(await now(scene), after, "It is exactly as he left it.");
    assert(await library.find("asset", assetId, null), "What was filmed is in the library.");
  }
});

it("leaves a scene alone that he took out of 3D, while it waited or while it was filmed", async () => {
  const spec = shotOf(12);
  const ways: [name: string, patch: object, mode?: "previs-3d"][] = [
    ["shown as stills", { previs: { mode: "keyframe", spec } }, "previs-3d"],
    ["taken back", { previs: null }, "previs-3d"],
    // Somebody else asked, and knows nothing of how it is shown. That he took it away is his word all the same.
    ["taken back from an agent", { previs: null }],
  ];
  // They wait behind this one, because one is filmed at a time.
  const before = await ask("previs", { spec: shotOf(LONG) });
  await before.started();
  const waiting = await Promise.all(
    ways.map(async ([name, patched, mode]) => {
      const scene = await sceneIn(projectId, { mode: "previs-3d", spec });
      const id = newId();
      const job = await ask("previs", { spec, sceneId: scene.id, ...(mode && { mode }) }, { id });
      await patch(scene, patched);
      return { name, job, id, after: await now(scene) };
    }),
  );
  const { entities } = await http.json(syncResponse, `/api/sync?scope=project&project=${projectId}&since=1`);
  const states = new Map(parseEntities(entities).flatMap((one) => (one.kind === "job" ? [[one.id, one.data.status] as const] : [])));
  for (const { id } of waiting) assert.equal(states.get(id), "queued", "He was faster than the worker.");
  for (const { name, job, after } of waiting) {
    const { assetId } = resultOf(await job.ended());
    assert.deepEqual(await now(after), after, name);
    assert(await library.find("asset", assetId, null), "What was filmed is in the library.");
  }
  const long = shotOf(LONG);
  const scene = await sceneIn(projectId, { mode: "previs-3d", spec: long });
  const running = await ask("previs", { spec: long, sceneId: scene.id, mode: "previs-3d" });
  await running.started();
  await patch(scene, { previs: { mode: "keyframe", spec: long } });
  const after = await now(scene);
  resultOf(await running.ended());
  assert.deepEqual(await now(scene), after);
  // And it is there when he still wants it.
  const wanted = await sceneIn(projectId, { mode: "previs-3d", spec });
  const { assetId } = resultOf(await run("previs", { spec, sceneId: wanted.id, mode: "previs-3d" }));
  assert.equal((await now(wanted)).data.previs?.assetId, assetId);
});

it("says what is on the scene when it runs once more, and not what it made since", async () => {
  const spec = shotOf(6);
  const scene = await sceneIn(projectId, { mode: "previs-3d", spec });
  const input = { spec, sceneId: scene.id, mode: "previs-3d", passes: ["clay"], keyframeFrames: [0, 5] };
  const jobId = newId();
  /** The same job on a worker that dies before it can say that it is done. Only its own page of the lease is missing. */
  const again = async (attempt: number) => {
    const signal = new AbortController().signal;
    const ctx = { jobId, attempt, projectId, library, files, signal, confirm: async () => undefined, writes: new Writes(library, jobId, { signal }), folder: await mkdtemp(at("again-")), progress: () => undefined } as unknown as JobContext;
    return previsJob.run(ctx, input);
  };
  const first = await again(1);
  const there = await now(scene);
  assert.equal(there.data.previs?.assetId, (first as JobResults["previs"]).assetId);
  const started = browsers.length;
  assert.deepEqual(await again(2), first);
  assert.equal(browsers.length, started, "There was nothing left to film.");
  // Two that never heard of each other. The second makes files of its own, and the first ones count.
  await ffmpeg(["-f", "lavfi", "-i", "color=blue:s=64x64", "-frames:v", "1", at("other.png")]);
  let made = 0;
  const { upload: real } = files;
  files.upload = async (path, facts, hold) => (made++, real.call(files, facts.mime === "image/png" ? at("other.png") : path, facts, hold));
  try {
    assert.deepEqual(await again(1), first);
  } finally {
    files.upload = real;
  }
  assert.equal(made, 4);
  assert.deepEqual(await now(scene), there);
  // Also when he has gone on since.
  await patch(there, { previs: { mode: "keyframe", spec: shotOf(7) } });
  const after = await now(scene);
  assert.deepEqual(await again(2), first);
  assert.deepEqual(await now(scene), after);
});

it("stops at once when it is cancelled, and leaves nothing behind", async () => {
  const spec = shotOf(24, { module: { source: "export default () => () => { for (;;); };" } });
  const scene = await sceneIn(projectId, { mode: "previs-3d", spec });
  const [id, before] = [newId(), browsers.length];
  const job = await ask("previs", { spec, sceneId: scene.id }, { id });
  await until(() => browsers.length > before, "a browser");
  const stopped = await fetch(`${api}/api/jobs/${id}/cancel`, { method: "POST", headers: { "x-alm": "1", "content-type": "application/json" }, body: "{}" });
  assert(stopped.ok, await stopped.text());
  assert.equal((await job.ended()).status, "cancelled");
  await until(() => browsers.every(({ pid }) => pid !== undefined && !isGroupLeft(pid)), "every browser to be gone", 15_000);
  await until(async () => (await readdir(join(at("work"), "jobs"))).length === 0, "its folder to be gone");
  assert.deepEqual(await now(scene), scene);
});

it("films with pictures of the library, is no freer than they are, and says plainly what is wrong", async () => {
  await ffmpeg(["-f", "lavfi", "-i", "color=red:s=64x64", "-frames:v", "1", at("art.png")]);
  const picture = await upload(at("art.png"), { mime: "image/png", rights: "unknown" });
  const withArt: PrevisSpec = shotOf(4, { assets: [{ id: "art", name: "Art", source: { type: "picture", assetId: picture }, position: [0, 1, 0] }] });
  const made = (await library.find("asset", resultOf(await run("previs", { spec: withArt })).assetId, null))?.data;
  assert.deepEqual([made?.rights, made?.madeFrom], ["unknown", [picture]]);
  // One of the private workspace makes all of it private, also for the studio.
  await ffmpeg(["-f", "lavfi", "-i", "color=green:s=64x64", "-frames:v", "1", at("ours.png")]);
  const ours = await files.upload(at("ours.png"), { name: "ours.png", mime: "image/png", workspace: "private", projectId: null, rights: "cleared" });
  const hidden = resultOf(await run("previs", { spec: shotOf(4, { assets: [{ id: "art", name: "Art", source: { type: "picture", assetId: ours }, position: [0, 1, 0] }] }), keyframeFrames: [1] }));
  for (const id of [hidden.assetId, ...(hidden.keyframeAssetIds ?? [])]) assert.equal((await library.find("asset", id, null))?.data.workspace, "private");
  // Somebody's photo is in every file that shows it, and nobody would see that in one of plain clay.
  await ffmpeg(["-f", "lavfi", "-i", "color=blue:s=64x64", "-frames:v", "1", at("photo.png")]);
  const photo = (await library.find("asset", await upload(at("photo.png"), { mime: "image/png" }), null)) ?? assert.fail();
  await patch(photo, { photoOfPerson: true });
  const shown = resultOf(await run("previs", { spec: shotOf(4, { assets: [{ id: "art", name: "Art", source: { type: "picture", assetId: photo.id }, position: [0, 1, 0] }] }), passes: ["clay", "depth"], keyframeFrames: [1] }));
  const all = [shown.assetId, shown.clayAssetId ?? "", shown.depthAssetId ?? "", ...(shown.keyframeAssetIds ?? [])];
  assert.equal(all.length, 4);
  for (const id of all) assert.equal((await library.find("asset", id, null))?.data.photoOfPerson, true, id);
  assert.equal(made?.photoOfPerson, undefined);
  const asset = (await library.find("asset", picture, null)) ?? assert.fail();
  await patch(asset, { rights: "blocked" });
  assert.match((await run("previs", { spec: withArt })).error ?? "", /^art\.png can't be used/);
  const broken = shotOf(4, { module: { source: "export default () => { nothing.here(); };" } });
  assert.match((await run("previs", { spec: broken })).error ?? "", /^The code of this previs doesn't work: nothing is not defined/);
});
