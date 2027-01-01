// Renders and exports against the real API and a throwaway database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import { QUIET_MIX } from "../../../engines/test/bench.ts";
import { appleSound } from "../../../engines/test/apple.ts";
import { numberedClip, readNumbers, scratch } from "../../../engines/test/helpers.ts";
import { probe } from "../../../engines/media/probe.ts";
import { countFrames } from "../../../engines/media/proxy.ts";
import { ffmpeg } from "../../../engines/tool.ts";
import { type DataOf, newId, type Section } from "../../web/src/protocol/index.ts";
import { Files } from "../src/files.ts";
import { type JobContext, JobError } from "../src/job.ts";
import { exportCut } from "../src/jobs/export.ts";
import { until } from "./fake-api.ts";
import { openStudio } from "./studio.ts";

const { at, http, library, files, projectId, change, patch, create, upload, derived, run } = await openStudio();

const sceneId = newId();
await create("scene", { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" }, sceneId);
await create("beat", { sceneId, order: "a0", speaker: "Karen", line: "That is a phone with extra steps.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
const clipId = await upload(await numberedClip(at("clip.mp4"), { frames: 200, tone: true, width: 640, height: 360 }), { mime: "video/mp4" });
await derived(clipId);

const card = (title: string, frames: number, template = "title"): Section => ({ id: newId(), type: "card", template, text: { title }, frames });
const clip = (assetId: string, start: number, frames: number): Section => ({ id: newId(), type: "clip", assetId, in: start, frames, fit: "cover", muted: false, sceneId });
const cutOf = (name: string, sections: Section[], extra: Partial<DataOf<"cut">> = {}) =>
  create("cut", { name, number: 1, status: "draft", basis: {}, mix: { ...QUIET_MIX, targetLufs: -20 }, format: { width: 640, height: 360, fps: 24 }, sections, ...extra });
const fileOf = async (assetId: unknown): Promise<{ path: string; data: DataOf<"asset"> }> => {
  const asset = await library.find("asset", String(assetId), null);
  assert(asset);
  return { path: await files.download(asset.data.sha256, asset.data.mime), data: asset.data };
};

it("renders a cut, marks what isn't cleared and puts the film on the cut", async () => {
  await ffmpeg(["-i", at("clip.mp4"), "-vf", "hue=s=0", at("grey.mp4")]);
  const assetId = await upload(at("grey.mp4"), { mime: "video/mp4", rights: "unknown" });
  await derived(assetId);
  const cut = await create("cut", {
    name: "Cut 1", number: 1, status: "draft", basis: {}, mix: { ...QUIET_MIX, targetLufs: -20 }, format: { width: 640, height: 360, fps: 24 },
    sections: [
      { id: newId(), type: "clip", assetId, in: 10, frames: 40, fit: "cover", muted: false, sceneId },
      { id: newId(), type: "card", template: "title", text: { title: "The Long Boil" }, frames: 24 },
    ],
  });
  const job = await run("render", { cutId: cut.id, preset: "review" });
  assert.equal(job.status, "succeeded", job.error);
  const film = await until(async () => {
    const asset = await library.find("asset", String(job.result?.assetId), null);
    return asset !== undefined && asset.data.derived.proxy !== undefined && asset;
  }, "the film to be prepared");
  assert.deepEqual([film.data.frames, film.data.width, film.data.rights, film.data.origin], [64, 640, "temp", "render"]);
  assert(job.result?.srtAssetId && job.result.vttAssetId);
  const after_ = await library.find("cut", cut.id, projectId);
  assert.deepEqual([after_?.data.renderAssetId, after_?.data.status], [film.id, "ready"]);
  const path = await files.download(film.data.sha256, "video/mp4");
  assert.equal(await countFrames(path), 64);
  assert.equal((await probe(path)).hasSound, true);

  const tall = await run("render", { cutId: cut.id, preset: "review-9x16+captions" });
  const square = await derived(String(tall.result?.assetId));
  assert.deepEqual([square.data.width, square.data.height, square.data.frames], [360, 640, 64]);
  assert.equal((await library.find("cut", cut.id, projectId))?.data.renderAssetId, film.id, "Another shape doesn't replace the film.");

  const asset = await library.find("asset", assetId, null);
  assert(asset);
  await patch(asset, { rights: "blocked" });
  const refused = await run("render", { cutId: cut.id, preset: "master" });
  assert.match(refused.error ?? "", /^grey\.mp4 can't be used/);
  assert.match((await run("render", { cutId: cut.id, preset: "best" })).error ?? "", /doesn't have a "best" preset/);
});

it("renders the live film with no cut at all", async () => {
  const job = await run("render", { preset: "review" });
  assert.equal(job.status, "succeeded", job.error);
  const film = await derived(String(job.result?.assetId));
  assert((film.data.frames ?? 0) > 48);
});

it("renders again when the cut changes under it, and attaches only what the cut shows", async () => {
  // Enough moving pictures to still be busy when the edit lands.
  const slow = Array.from({ length: 12 }, (_, index) => card(`Slow ${index}`, 48, "presents"));
  const cut = await cutOf("Busy", [...slow, clip(clipId, 0, 24)]);
  const id = newId();
  const rendering = run("render", { cutId: cut.id, preset: "review" }, { id });
  await new Promise((resolve) => setTimeout(resolve, 900));
  await patch(cut, { sections: [clip(clipId, 50, 30)] });
  const job = await rendering;
  assert.equal(job.status, "succeeded", job.error);
  const now = await library.find("cut", cut.id, projectId);
  assert.equal(now?.data.renderAssetId, job.result?.assetId);
  assert.deepEqual(await readNumbers((await fileOf(job.result?.assetId)).path), Array.from({ length: 30 }, (_, n) => 50 + n));
});

it("shows a silent-only clip in a render through its silent copy", async () => {
  const secret = await upload(await numberedClip(at("secret.mp4"), { frames: 60, tone: true, width: 640, height: 360 }), { mime: "video/mp4", silentOnly: true });
  await derived(secret);
  const cut = await cutOf("Silent", [clip(secret, 12, 24)]);
  const { path } = await fileOf((await run("render", { cutId: cut.id, preset: "master" })).result?.assetId);
  assert.deepEqual(await readNumbers(path), Array.from({ length: 24 }, (_, n) => 12 + n));
  const loudest = await ffmpeg(["-i", path, "-map", "0:a:0", "-f", "s16le", "-"]);
  assert(loudest.every((byte) => byte === 0));
});

it("renders with an SVG logo and an Apple sound through their copies", async () => {
  await writeFile(at("mark.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 9"><rect width="16" height="9" fill="white"/></svg>');
  await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", at("ping.wav")]);
  const [mark, ping] = [await upload(at("mark.svg"), { mime: "image/svg+xml" }), await upload(await appleSound(at("ping.wav"), at("ping.caf")), { mime: "audio/x-caf" })];
  await Promise.all([derived(mark), derived(ping)]);
  const sting = { assetId: ping, at: 0, in: 0, frames: 24, gainDb: 0, fadeIn: 0, fadeOut: 0 };
  const track = { id: newId(), role: "effects" as const, name: "Sting", clips: [sting], gainDb: 0, muted: false, solo: false };
  const cut = await cutOf("Logo", [{ id: newId(), type: "still", assetId: mark, frames: 24 }], { mix: { ...QUIET_MIX, targetLufs: -20, tracks: [track] } });
  const job = await run("render", { cutId: cut.id, preset: "master" });
  assert.equal(job.status, "succeeded", job.error);
  const { path } = await fileOf(job.result?.assetId);
  const [level = 0] = await ffmpeg(["-i", path, "-vf", "scale=1:1,format=gray", "-frames:v", "1", "-f", "rawvideo", "-"]);
  assert(level > 220, "The logo is on screen.");
  const sound = await ffmpeg(["-i", path, "-map", "0:a:0", "-f", "s16le", "-"]);
  assert(sound.some((byte) => byte !== 0), "The sting is heard.");
});

it("exports everything from one version of a cut", async () => {
  const cut = await cutOf("Final", [clip(clipId, 0, 48), card("Out now", 24)]);
  const presets = ["master", "review", "master-9x16", "review-1x1+captions", "captions", "stems", "poster"];
  const job = await run("export", { cutId: cut.id, presets, audience: "public" });
  assert.equal(job.status, "succeeded", job.error);
  const made = await Promise.all((job.result?.assetIds as string[]).map(fileOf));
  assert.deepEqual(made.map(({ data }) => data.name), [
    "The Long Boil, master.mp4", "The Long Boil.mp4", "The Long Boil, 9x16.mp4", "The Long Boil, 1x1, captions.mp4",
    "The Long Boil, captions.srt", "The Long Boil, captions.vtt", "The Long Boil, dialogue.flac", "The Long Boil, poster.jpg",
  ]);
  assert(made.every(({ data }) => data.rights === "cleared" && data.origin === "render"));
  const sizes = await Promise.all(made.slice(0, 4).map(async ({ path }) => {
    const { picture } = await probe(path);
    return [picture?.width, picture?.height, await countFrames(path)];
  }));
  assert.deepEqual(sizes, [[640, 360, 72], [640, 360, 72], [360, 640, 72], [360, 360, 72]]);
  assert.match(String(await (await http.send(`/media/${made[4]?.data.sha256}`)).text()), /That is a phone/);
  assert.equal((await library.find("cut", cut.id, projectId))?.data.renderAssetId, undefined, "An export is not the cut's own film.");

  // Whatever he calls a version, its file says what it is.
  const version = await cutOf("The one for Instagram", [clip(clipId, 0, 48)], { versionOf: cut.id, targetFrames: 48, format: { width: 360, height: 640, fps: 24 } });
  const short = await run("export", { cutId: version.id, presets: ["master", "review+captions", "poster"], audience: "public" });
  assert.equal(short.status, "succeeded", short.error);
  const files = await Promise.all((short.result?.assetIds as string[]).map(fileOf));
  assert.deepEqual(files.map(({ data }) => data.name), ["The Long Boil, 2 seconds, 9x16, master.mp4", "The Long Boil, 2 seconds, 9x16, captions.mp4", "The Long Boil, 2 seconds, 9x16, poster.jpg"]);
});

it("packs an approved cut into a page for guests, with the poster he chose", async () => {
  const cut = await cutOf("Guests", [clip(clipId, 0, 48), card("Out now", 24)]);
  const input = { cutId: cut.id, presets: ["page@30"], audience: "public" };
  assert.match((await run("export", input)).error ?? "", /^Approve this cut first/);
  await patch(cut, { status: "approved" });
  assert.match((await run("export", { ...input, audience: "private" })).error ?? "", /can't be for private review/);
  const job = await run("export", input);
  assert.equal(job.status, "succeeded", job.error);
  const page = await fileOf((job.result?.assetIds as string[])[0]);
  assert.equal(page.data.name, "The Long Boil, guest page.zip");
  const folder = await scratch();
  execFileSync("unzip", ["-q", page.path, "-d", folder]);
  assert.deepEqual((await readdir(folder)).sort(), ["film.mp4", "index.html", "poster.jpg"]);
  assert.equal(await countFrames(join(folder, "film.mp4")), 72);
  const still = at("page-poster.mp4");
  await ffmpeg(["-loop", "1", "-i", join(folder, "poster.jpg"), "-frames:v", "1", "-pix_fmt", "yuv420p", still]);
  assert.deepEqual(await readNumbers(still), [30]);
  const html = await readFile(join(folder, "index.html"), "utf8");
  assert.match(html, /<title>The Long Boil<\/title>/);
  const [, captions = ""] = /src="data:text\/vtt;base64,([^"]+)"/.exec(html) ?? [];
  assert.match(Buffer.from(captions, "base64").toString(), /^WEBVTT[^]*That is a phone/);
  assert.doesNotMatch(html, /https?:/, "It loads nothing from anywhere else.");
});

it("allows temp files in public exports, keeps blocked files out, and says which file it is", async () => {
  await ffmpeg(["-i", at("clip.mp4"), "-vf", "negate", "-t", "2", at("borrowed.mp4")]);
  const borrowed = await upload(at("borrowed.mp4"), { mime: "video/mp4", rights: "cleared" });
  await derived(borrowed);
  const cut = await cutOf("Borrowed", [clip(borrowed, 0, 24)]);
  const input = { cutId: cut.id, presets: ["review", "captions"], audience: "public" };
  const asset = await library.find("asset", borrowed, null);
  assert(asset);
  await patch(asset, { rights: "temp" });
  const tempPublic = await run("export", input);
  assert.equal(tempPublic.status, "succeeded", tempPublic.error);
  const here = await run("export", { ...input, audience: "private" });
  assert.equal(here.status, "succeeded", here.error);
  assert.equal((await fileOf((here.result?.assetIds as string[])[0])).data.rights, "temp");
  // Explicitly blocked files stay out of public exports: the API refuses at its door, and the worker asks again.
  const latestAsset = await library.find("asset", borrowed, null);
  assert(latestAsset);
  await patch(latestAsset, { rights: "blocked" });
  await assert.rejects(run("export", input), /borrowed\.mp4/);
  const signal = new AbortController().signal;
  await assert.rejects(exportCut.run({ http, signal } as JobContext, input), (error) => error instanceof JobError && /borrowed\.mp4/.test(error.message));
});

it("says what is in every file it makes, so the rules for that still hold", async () => {
  const mayor = await create("character", { name: "The Mayor", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "parodyPending" });
  const scene = await create("scene", { order: "a1", title: "Town hall", status: "open", action: "", sound: "" });
  const line = await create("beat", { sceneId: scene.id, order: "a0", speaker: "Mayor", characterId: mayor.id, line: "Vote for me.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
  const cut = await cutOf("Parody", [{ ...clip(clipId, 0, 24), sceneId: scene.id }]);
  const tall = await run("render", { cutId: cut.id, preset: "review-9x16" });
  const all = await run("export", { cutId: cut.id, presets: ["poster", "stems", "captions"], audience: "private" });
  const live = await run("render", { preset: "review" });
  for (const id of [tall.result?.assetId, tall.result?.srtAssetId, ...(all.result?.assetIds as string[]), live.result?.assetId]) {
    const { data } = await fileOf(id);
    for (const source of [scene.id, line.id, mayor.id]) assert(data.madeFrom?.includes(source), data.name);
  }
  assert((await fileOf(tall.result?.assetId)).data.madeFrom?.includes(clipId));
  // A pending parody passes public export; an explicitly blocked person still stops a cut holding that finished film.
  const second = await cutOf("Again", [clip(String(tall.result?.assetId), 0, 24)]);
  const allowed = await run("export", { cutId: second.id, presets: ["master"], audience: "public" });
  assert.equal(allowed.status, "succeeded", allowed.error);
  await patch(mayor, { likeness: "blocked" });
  await assert.rejects(run("export", { cutId: second.id, presets: ["master"], audience: "public" }), /The Mayor/);
});

it("never stores a sound that was turned off while it rendered", async () => {
  const check = await upload(await numberedClip(at("check-in.mp4"), { frames: 72, tone: true, width: 640, height: 360 }), { mime: "video/mp4" });
  const asset = await derived(check);
  const slow = Array.from({ length: 10 }, (_, index) => card(`Quiet ${index}`, 48, "presents"));
  const cut = await cutOf("Check-in", [clip(check, 0, 48), ...slow]);
  const rendering = run("render", { cutId: cut.id, preset: "review-1x1" });
  await new Promise((resolve) => setTimeout(resolve, 900));
  await patch(asset, { silentOnly: true });
  const job = await rendering;
  assert.equal(job.status, "succeeded", job.error);
  const { path } = await fileOf(job.result?.assetId);
  const sound = await ffmpeg(["-i", path, "-map", "0:a:0", "-f", "s16le", "-"]);
  assert(sound.every((byte) => byte === 0));
});

it("starts over by itself when a sound is turned off and its file is gone before it is read", async (t) => {
  const { download } = Files.prototype;
  t.after(() => (Files.prototype.download = download));
  const makes = [["render", { preset: "review" }], ["export", { presets: ["stems", "poster"], audience: "private" }]] as const;
  for (const [index, [type, input]] of makes.entries()) {
    const check = await upload(await numberedClip(at(`gone-${index}.mp4`), { frames: 91 + index, tone: true, width: 640, height: 360 }), { mime: "video/mp4" });
    const asset = await derived(check);
    let isTurnedOff = false;
    Files.prototype.download = async function (this: Files, sha256, mime, signal) {
      const path = await download.call(this, sha256, mime, signal);
      if (sha256 !== asset.data.sha256 || isTurnedOff) return path;
      isTurnedOff = true;
      await patch(asset, { silentOnly: true });
      await until(() => stat(path).then(() => false, () => true), "the file to go");
      return path;
    };
    const cut = await cutOf(`Gone ${index}`, [clip(check, 0, 48)]);
    const job = await run(type, { cutId: cut.id, ...input });
    assert.equal(job.status, "succeeded", job.error);
    assert(isTurnedOff, `The ${type} never read the clip.`);
    if (type === "export") continue;
    const sound = await ffmpeg(["-i", (await fileOf(job.result?.assetId)).path, "-map", "0:a:0", "-f", "s16le", "-"]);
    assert(sound.every((byte) => byte === 0));
  }
});

it("goes by the stricter of a score's rights and its file's", async () => {
  const song = await upload(at("clip.mp4"), { mime: "video/mp4" });
  const mixWith = (rights: "temp" | "blocked") => ({ mix: { ...QUIET_MIX, targetLufs: -20, scores: [{ id: "s", name: "Borrowed tune", assetId: song, rights }], activeScoreId: "s" } });
  const temp = await run("render", { cutId: (await cutOf("Tune", [card("Tune", 24)], mixWith("temp"))).id, preset: "master" });
  assert.equal((await fileOf(temp.result?.assetId)).data.rights, "temp");
  const blocked = await run("render", { cutId: (await cutOf("No tune", [card("Tune", 24)], mixWith("blocked"))).id, preset: "master" });
  assert.match(blocked.error ?? "", /Borrowed tune/);
});

it("holds a moving picture still, as the player does", async () => {
  await ffmpeg(["-f", "lavfi", "-i", "color=red:s=320x180:r=10:d=0.1", "-f", "lavfi", "-i", "color=blue:s=320x180:r=10:d=2", "-filter_complex", "concat", at("moving.gif")]);
  const moving = await upload(at("moving.gif"), { mime: "image/gif" });
  await derived(moving);
  // The slow push keeps the browser drawing, which is when it would move on to the blue frames.
  const move = { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } };
  const cut = await cutOf("Gif", [{ id: newId(), type: "still", assetId: moving, frames: 48, move }]);
  const { path } = await fileOf((await run("render", { cutId: cut.id, preset: "master" })).result?.assetId);
  const colours = await ffmpeg(["-i", path, "-vf", "scale=1:1,format=rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "-"]);
  for (let at = 0; at < colours.length; at += 3) assert((colours[at] ?? 0) > 200 && (colours[at + 2] ?? 255) < 60, `frame ${at / 3}`);
});

it("captions a cut with the words it was made with", async () => {
  const scene = await create("scene", { order: "a2", title: "Doorway", status: "open", action: "", sound: "" });
  const fields = { sceneId: scene.id, action: "", advance: { type: "frames" as const, frames: 24 }, gapFrames: 0, alternates: [] };
  const first = await create("beat", { ...fields, order: "a0", line: "What was really said." });
  const second = await create("beat", { ...fields, order: "a1", line: "And this too." });
  const cut = await cutOf("Old words", [{ ...clip(clipId, 0, 72), sceneId: scene.id }]);
  // More edits than one answer about its history holds.
  for (let edit = 0; edit < 505; edit += 5) {
    const { rev } = (await library.find("beat", first.id, projectId)) ?? first;
    await Promise.all([0, 1, 2, 3, 4].map((n) => change("Test", [{ op: "patch", id: first.id, baseRev: rev, patch: [{ line: `Something newer ${edit}.` }, { action: `${edit}` }, { gesture: `${edit}` }, { speaker: `${edit}` }, { gapFrames: edit }][n] ?? {} }])));
  }
  await change("Test", [{ op: "delete", id: second.id, baseRev: second.rev }]);
  await create("beat", { ...fields, order: "a2", line: "Added later." });
  const job = await run("export", { cutId: cut.id, presets: ["captions"], audience: "private" });
  const { data } = await fileOf((job.result?.assetIds as string[])[0]);
  const srt = await (await http.send(`/media/${data.sha256}`)).text();
  assert.match(srt, /What was really said\.[\s\S]*And this too\./);
  assert.doesNotMatch(srt, /newer|later/);
});

it("says so when there is nothing in an export", async () => {
  const cut = await cutOf("Mute", [card("Only words", 24)]);
  const job = await run("export", { cutId: cut.id, presets: ["captions", "stems"], audience: "private" });
  assert.equal(job.error, "There is nothing to export. This cut has no words and no sound.");
});

it("makes a design into a PNG, a JPG and a PDF, with the kit's own mark and typeface", async () => {
  // A mark from a kit is usually an SVG, and FFmpeg may not read those.
  await writeFile(at("mark.svg"), '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#00ff00"/></svg>');
  const logoAssetId = await upload(at("mark.svg"), { mime: "image/svg+xml", rights: "cleared" });
  await derived(logoAssetId);
  const face = new URL("../../web/node_modules/@fontsource/bebas-neue/files/bebas-neue-latin-400-normal.woff2", import.meta.url).pathname;
  const fontAssetId = await upload(face, { mime: "font/woff2", rights: "cleared" });
  const text = { design: "big", title: "Supper", ground: "#0000ff", ink: "#ffffff", accent: "#ffffff", logoInk: "#00ff00", logoAt: "0 100 40", face: "Kit test" };
  const design: Section = { id: newId(), type: "card", template: "design", text, frames: 24, logoAssetId, fontAssetId };
  const cut = await create("cut", { name: "Version 1", number: 1, status: "draft", basis: {}, mix: QUIET_MIX, format: { width: 1080, height: 1350, fps: 24 }, sections: [design] });
  const job = await run("export", { cutId: cut.id, presets: ["picture", "picture-600x900-jpg", "picture-pdf"], audience: "public" });
  assert.equal(job.status, "succeeded", job.error);
  const made = await Promise.all((job.result?.assetIds as string[]).map(fileOf));
  assert.deepEqual(made.map(({ data }) => [data.name.replace(/^.*Version 1 /, ""), data.mime, data.rights]), [
    ["1080x1350.png", "image/png", "cleared"], ["600x900.jpg", "image/jpeg", "cleared"], ["1080x1350.pdf", "application/pdf", "cleared"],
  ]);
  const [png, jpg, pdf] = made;
  assert(png && jpg && pdf);
  for (const [{ path }, width, height] of [[png, 1080, 1350], [jpg, 600, 900]] as const) {
    const { picture } = await probe(path);
    assert.deepEqual([picture?.width, picture?.height], [width, height]);
    const colorAt = async (x: number, y: number): Promise<number[]> => [...(await ffmpeg(["-i", path, "-vf", `crop=2:2:${x}:${y}`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]))].slice(0, 3);
    const near = (color: number[], wanted: number[]): boolean => color.every((value, index) => Math.abs(value - (wanted[index] ?? 0)) < 12);
    assert(near(await colorAt(width - 4, 4), [0, 0, 255]), "the ground reaches the edge");
    assert(near(await colorAt(width * 0.2, height - width * 0.12), [0, 255, 0]), "the mark stands where it was put");
  }
  const bytes = await readFile(pdf.path, "latin1");
  assert(/MediaBox \[0 0 810 101[23]/.test(bytes), "the page has the picture's shape");
  assert(/FontName \/\w+\+BebasNeue/.test(bytes), "the letters are still letters, in the kit's typeface");
  assert.match((await run("export", { cutId: cut.id, presets: ["picture-huge"], audience: "private" })).error ?? "", /can't make a "picture-huge"/);

  // An agent sees no picture, so the job says what nobody can read in it. The file is made all the same.
  assert.equal(job.result?.warnings, undefined);
  const hidden = await create("cut", { ...cut.data, name: "Version 2", sections: [{ ...design, text: { ...text, titleColor: text.ground } }] });
  const warned = await run("export", { cutId: hidden.id, presets: ["picture"], audience: "private" });
  assert.deepEqual([warned.status, warned.result?.warnings], ["succeeded", ["picture: The headline can’t be read on what is behind it."]]);

  // Files are asked for by version. A later one never passes for the one he saw.
  await patch(cut, { sections: [{ ...design, text: { ...text, title: "Late supper" } }] });
  const late = await run("export", { cutId: cut.id, rev: cut.rev, presets: ["picture"], audience: "private" });
  assert.deepEqual([late.status, late.error], ["failed", "This changed while its file was being made. Make it again."]);

  // A typeface with unknown rights passes public export; an explicitly blocked one is refused.
  const typeface = async () => (await library.find("asset", fontAssetId, null)) ?? assert.fail("The typeface is gone.");
  await patch(await typeface(), { rights: "unknown" });
  const publicUnknown = await run("export", { cutId: cut.id, presets: ["picture"], audience: "public" });
  assert.equal(publicUnknown.status, "succeeded", publicUnknown.error);
  const own = await run("export", { cutId: cut.id, presets: ["picture"], audience: "private" });
  assert.equal((await fileOf((own.result?.assetIds as string[])[0])).data.rights, "temp");
  await patch(await typeface(), { rights: "blocked" });
  await assert.rejects(run("export", { cutId: cut.id, presets: ["picture"], audience: "public" }), /bebas-neue/);
  assert.match((await run("export", { cutId: cut.id, presets: ["picture"], audience: "private" })).error ?? "", /^bebas-neue.*can't be used/);
});
