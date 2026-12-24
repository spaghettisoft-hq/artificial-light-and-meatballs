// Memes against the real API, with pretend command line tools.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, it } from "node:test";
import { numberedClip } from "../../../engines/test/helpers.ts";
import { probe } from "../../../engines/media/probe.ts";
import { ffmpeg } from "../../../engines/tool.ts";
import { nameOf, readMeme } from "../../web/src/memes/meme.ts";
import type { DataOf, EntityOf } from "../../web/src/protocol/index.ts";
import { fakeAgents } from "./fake-agents.ts";
import { openStudio } from "./studio.ts";

const tools = await mkdtemp(join(tmpdir(), "alm-memes-"));
const agents = await fakeAgents(tools);
after(() => rm(tools, { recursive: true, force: true }));
const { at, library, files, create, patch, upload, derived, run } = await openStudio();

const says = (caption: string, extra: object = {}) => ({ seen: "A man waits.", drafts: ["1", "2", "3", "4", "5", "6"], picture: 0, caption, second: "", from: 3, to: 7, ...extra });
const ABOVE = "black type on white";
const ACROSS = "huge type across the top";

async function newMeme(data: Partial<DataOf<"project">> = {}): Promise<string> {
  const project = await create("project", { type: "meme", title: "A wait", stage: "idea", workspace: "studio", fps: 24, aspect: "1:1", archived: false, ...data });
  return project.id;
}
async function cutsIn(project: string): Promise<EntityOf<"cut">[]> {
  const all = await library.project(project);
  return all.filter((one): one is EntityOf<"cut"> & typeof one => one.kind === "cut" && one.projectId === project).sort((a, b) => a.data.number - b.data.number);
}

const clipId = await upload(await numberedClip(at("clip.mp4"), { frames: 240, tone: true, width: 640, height: 360 }), { mime: "video/mp4", projectId: null });
await derived(clipId);
const { data: facts } = await derived(clipId);

it("writes three that differ, and carries on when one writer can't", async () => {
  const project = await newMeme();
  await agents.play([
    { tool: "claude", when: ABOVE, say: says("the dentist said “huh”.") },
    { tool: "claude", when: ACROSS, say: says("minutes of the meeting", { second: "there was no meeting", from: 90, to: 95 }) },
    { tool: "codex", fail: "usage limit reached" },
  ]);
  const job = await run("crew", { prompt: "", context: { ask: "memes", assetId: clipId } }, { project });
  assert.equal(job.status, "succeeded", job.error);
  assert.match(String(job.result?.reply), /2 of three.*Codex has used up/);
  const memes = (await cutsIn(project)).map(({ data }) => readMeme(data, () => facts));
  assert.deepEqual(memes.map((meme) => meme?.layout), ["bar", "over"]);
  assert.deepEqual(memes[0]?.words, { words: "the dentist said “huh”" });
  assert.deepEqual([memes[0]?.picture?.in, memes[0]?.picture?.frames], [72, 96]);
  assert(memes[1]?.picture && memes[1].picture.in + memes[1].picture.frames <= 240, "Times past the end get a moment that is there.");
  assert((await agents.requests()).every(({ pictures }) => pictures > 0), "Everybody gets to look.");

  // The next round knows the first.
  await agents.play([{ say: says("another one") }]);
  await run("crew", { prompt: "meaner", context: { ask: "memes", assetId: clipId } }, { project });
  const [asked] = await agents.requests();
  assert.match(asked?.prompt ?? "", /meaner[\s\S]*Already made[\s\S]*the dentist said/);
  assert.deepEqual((await cutsIn(project)).map(({ data }) => data.number), [1, 3, 4, 5, 6]);
});

it("needs no picture, and never shows a private clip", async () => {
  const project = await newMeme({ idea: "a sign for people who microwave fish" });
  await agents.play([{ say: says("we know", { second: "it was you" }) }]);
  const job = await run("crew", { prompt: "", context: { ask: "memes" } }, { project });
  assert.equal(job.status, "succeeded", job.error);
  assert.deepEqual((await cutsIn(project)).map(({ data }) => data.signs?.[0]?.template), ["meme-poster", "meme-note", "meme-sign"]);

  await agents.play([]);
  const hidden = await upload(await numberedClip(at("private.mp4"), { frames: 100, width: 320, height: 180 }), { mime: "video/mp4", silentOnly: true, projectId: null });
  const refused = await run("crew", { prompt: "", context: { ask: "memes", assetId: hidden } }, { project });
  assert.equal(refused.status, "failed");
  assert.match(refused.error ?? "", /private/);
  assert.equal((await agents.requests()).length, 0);
});

it("does what he asks in a sentence, in one step each", async () => {
  const project = await newMeme();
  await agents.play([{ say: says("first try") }]);
  await run("crew", { prompt: "", context: { ask: "memes", assetId: clipId } }, { project });
  await agents.play([{ say: { edits: [{ number: 1, first: "shorter", shape: "9:16", sound: false, from: 2, to: 4 }], export: 1, reply: "Cut it to two seconds." } }]);
  const job = await run("crew", { prompt: "make the first one short, tall and silent, and give me the file", context: {} }, { project });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal((job.result?.changeIds as string[]).length, 1);
  const [cut] = await cutsIn(project);
  const meme = cut && readMeme(cut.data, () => facts);
  assert(meme);
  assert.deepEqual([meme.shape, meme.muted, meme.picture?.in, meme.picture?.frames, nameOf(meme)], ["9:16", true, 48, 48, "shorter"]);
});

it("keeps the crew's trims inside the clip", async () => {
  const project = await newMeme();
  await agents.play([{ say: says("ten seconds") }]);
  await run("crew", { prompt: "", context: { ask: "memes", assetId: clipId } }, { project });
  const trimTo = async (edit: object): Promise<number[]> => {
    await agents.play([{ say: { edits: [{ number: 1, ...edit }], reply: "Done." } }]);
    const job = await run("crew", { prompt: "trim it", context: {} }, { project });
    assert.equal(job.status, "succeeded", job.error);
    const [cut] = await cutsIn(project);
    const section = cut?.data.sections.at(-1);
    assert(section?.type === "clip");
    return [section.in, section.in + section.frames];
  };
  assert.deepEqual(await trimTo({ from: 2, to: 4 }), [48, 96]);
  assert.deepEqual(await trimTo({ from: 12, to: 15 }), [228, 240], "Nothing past the last frame.");
  assert.deepEqual(await trimTo({ from: 0, to: 99 }), [0, 240]);
  assert.deepEqual(await trimTo({ from: 6 }), [144, 240], "A later start keeps the end.");

  // Backwards makes no sense, so it is asked again.
  await agents.play([{ once: true, say: { edits: [{ number: 1, from: 5, to: 3 }], reply: "Done." } }, { say: { edits: [{ number: 1, from: 3, to: 5 }], reply: "Done." } }]);
  const job = await run("crew", { prompt: "trim it", context: {} }, { project });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal((await agents.requests()).length, 2);
  const [cut] = await cutsIn(project);
  assert.deepEqual([cut?.data.sections.at(-1)?.type === "clip" && cut.data.sections.at(-1)], [{ ...cut?.data.sections.at(-1), in: 72, frames: 48 }]);
});

it("leaves an approved meme alone, and puts every edit in one new version", async () => {
  const project = await newMeme();
  await agents.play([{ say: says("first try") }]);
  await run("crew", { prompt: "", context: { ask: "memes", assetId: clipId } }, { project });
  const [first] = await cutsIn(project);
  assert(first);
  await patch(first, { status: "approved" });
  const [approved] = await cutsIn(project);
  await agents.play([{ say: { edits: [{ number: 1, first: "shorter" }, { number: 1, shape: "1:1" }], export: 1, reply: "It is a new version." } }]);
  const job = await run("crew", { prompt: "shorter, and square", context: {} }, { project });
  assert.equal(job.status, "succeeded", job.error);
  const cuts = await cutsIn(project);
  assert.equal(cuts.length, 4);
  assert.deepEqual(cuts[0], approved);
  const version = cuts[3];
  assert(version);
  const { parentId, status, number } = version.data;
  assert.deepEqual([parentId, status, number], [first.id, "draft", 4]);
  const meme = readMeme(version.data, () => facts);
  assert.deepEqual([meme && nameOf(meme), meme?.shape], ["shorter", "1:1"]);
  assert.equal((job.result?.changeIds as string[]).length, 2);
  const made = (await library.changedSince(1)).find((one) => one.kind === "job" && one.projectId === project && one.data.type === "export");
  assert(made?.kind === "job");
  assert.equal(made.data.input.cutId, version.id);
});

it("knows which one he means when two rounds gave the same number", async () => {
  const project = await newMeme();
  await agents.play([{ say: says("one of many") }]);
  await run("crew", { prompt: "", context: { ask: "memes", assetId: clipId } }, { project });
  const [first] = await cutsIn(project);
  assert(first);
  const twin = await create("cut", first.data, undefined, project);
  await agents.play([{ say: { edits: [{ number: 2, first: "only this one" }], reply: "Done." } }]);
  const job = await run("crew", { prompt: "change this one", context: { cutId: twin.id } }, { project });
  assert.equal(job.status, "succeeded", job.error);
  const [asked] = await agents.requests();
  assert.match(asked?.prompt ?? "", /# What is on their screen\n\nNumber 2/);
  const changed = (await cutsIn(project)).filter(({ data }) => data.name === "only this one");
  assert.deepEqual(changed.map(({ id }) => id), [twin.id]);
});

it("makes a still into a PNG with nothing lost, at any size", async () => {
  await ffmpeg(["-f", "lavfi", "-i", "color=c=0x20a040:s=400x300", "-frames:v", "1", at("green.png")]);
  const picture = await upload(at("green.png"), { mime: "image/png", projectId: null });
  await derived(picture);
  const project = await newMeme();
  await agents.play([{ say: says("grass") }]);
  await run("crew", { prompt: "", context: { ask: "memes", assetId: picture } }, { project });
  const [cut] = await cutsIn(project);
  const job = await run("export", { cutId: cut?.id, rev: cut?.rev, presets: ["picture", "picture-300x500"], audience: "private" }, { project });
  assert.equal(job.status, "succeeded", job.error);
  const paths = await Promise.all((job.result?.assetIds as string[]).map(async (id) => {
    const asset = await library.find("asset", id, null);
    assert.equal(asset?.data.mime, "image/png");
    return files.download(asset?.data.sha256 ?? "", "image/png");
  }));
  const sizes = await Promise.all(paths.map(async (path) => (await probe(path)).picture));
  assert.deepEqual(sizes.map((one) => [one?.width, one?.height]), [[cut?.data.format.width, cut?.data.format.height], [300, 500]]);
  const colorAt = async (y: string): Promise<number[]> => [...(await ffmpeg(["-i", paths[0] ?? "", "-vf", `crop=1:1:iw-1:${y},format=rgb24`, "-f", "rawvideo", "pipe:1"]))];
  assert.deepEqual(await colorAt("0"), [255, 255, 255], "White above.");
  const below = await colorAt("ih-1");
  assert([0x20, 0xa0, 0x40].every((value, index) => Math.abs(value - (below[index] ?? 0)) <= 3), `The picture below, in its own color: ${below.join()}`);
});
