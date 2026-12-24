import assert from "node:assert/strict";
import { copyFile, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { buildFilm, type Entity, type EntityOf } from "../../apps/web/src/film/index.ts";
import type { DataOf } from "../../apps/web/src/protocol/index.ts";
import { openBrowser } from "../browser.ts";
import { Stage } from "../cut/stage.ts";
import { EXACT } from "../media/filters.ts";
import { probe } from "../media/probe.ts";
import { type DeckRequest, type DeckType, makeDeck } from "../slides/deck.ts";
import { planSlides } from "../slides/plan.ts";
import { ffmpeg, run, tool } from "../tool.ts";
import { asset, bench, cutOf } from "./bench.ts";
import { numberedClip, readNumbers, scratch } from "./helpers.ts";
import { htmlOf, type ReadDeck, readPptx } from "./read-pptx.ts";

const folder = await scratch();
const at = (name: string): string => join(folder, name);
await numberedClip(at("wide.mp4"), { frames: 240, width: 640, height: 360, tone: true });
// Another codec and another shape, as a phone may send.
await numberedClip(at("tall.mp4"), { frames: 72, width: 720, height: 960 });
await ffmpeg(["-i", at("tall.mp4"), "-c:v", "libx265", "-tag:v", "hvc1", at("phone.mov")]);
await ffmpeg(["-f", "lavfi", "-i", "mandelbrot=size=1600x900:rate=1", "-frames:v", "1", at("chart.png")]);
await ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=1200x1200:rate=1", "-frames:v", "1", at("square.png")]);
const files: Record<string, string> = { wide: at("wide.mp4"), phone: at("phone.mov"), chart: at("chart.png"), square: at("square.png") };
const assets = [
  asset("wide", { media: "video", mime: "video/mp4", frames: 240, fps: 24, derived: { peaks: "0".repeat(64) } }),
  asset("phone", { media: "video", mime: "video/quicktime", frames: 72, fps: 24 }),
  asset("chart", { media: "image", mime: "image/png" }),
  asset("square", { media: "image", mime: "image/png" }),
];

const entity = <K extends Entity["kind"]>(kind: K, id: string, data: DataOf<K>): EntityOf<K> =>
  // The kind and its data are paired by the type parameter.
  ({ id, kind, projectId: "p", rev: 1, data, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: { type: "owner", name: "Director" } }) as unknown as EntityOf<K>;
let made = 0;
const scene = (id: string, title = "", frameAssetId?: string): Entity =>
  entity("scene", id, { order: `a${String(made++).padStart(2, "0")}`, title, status: "open", action: "", sound: "", ...(frameAssetId && { frameAssetId }) });
const beat = (id: string, sceneId: string, line: string, more: Partial<DataOf<"beat">> = {}): Entity =>
  entity("beat", id, { sceneId, order: `a${String(made++).padStart(2, "0")}`, line, action: "", advance: { type: "cue" }, gapFrames: 0, alternates: [], ...more });
const clipOn = (sceneId: string, assetId: string, beatIds: string[]): Entity[] => [
  entity("shot", `shot-${assetId}`, { sceneId, order: "a0", beatIds, title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24, pickedTakeId: `take-${assetId}` }),
  entity("take", `take-${assetId}`, { shotId: `shot-${assetId}`, number: 1, assetId, status: "picked", recipe: { provider: "x", model: "", prompt: "", params: {}, referenceAssetIds: [] } }),
];

/** Ten clicks and two clips. */
const talk: Entity[] = [
  entity("project", "p", { type: "presentation", title: "Slow & steady", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }),
  scene("s1", "The long boil"),
  beat("b1", "s1", "Good morning.", { action: "Wait for quiet" }),
  beat("b2", "s1", "We are here to talk about water."),
  scene("s2", "What the numbers say about it", "chart"),
  beat("b3", "s2", "Look at the edge & not the middle."),
  beat("b4", "s2", "Nine < ten", { speaker: "On screen" }),
  scene("s3"),
  beat("b5", "s3", "Watch the pot."),
  beat("b6", "s3", "It never boils."),
  ...clipOn("s3", "wide", ["b5", "b6"]),
  scene("s4"),
  beat("b7", "s4", "And this is my kitchen."),
  ...clipOn("s4", "phone", ["b7"]),
  scene("s5"),
  beat("b8", "s5", "Patience is a word for people who have already eaten, and who have no idea how loud the rest of us are."),
  scene("s6", "", "square"),
  scene("s7", "Thank you"),
  beat("b9", "s7", "That's all."),
];
const film = buildFilm([...talk, ...assets], { projectId: "p" });
const actions = new Map([["b1", "Wait for quiet"]]);

const stage = new Stage();
const browser = await openBrowser();
after(async () => {
  await stage[Symbol.asyncDispose]();
  await browser.close();
});
const make = async (type: DeckType, request: Partial<DeckRequest> = {}): Promise<string> => {
  const target = at(`talk.${type}`);
  const fetch = async (id: string) => ({ path: files[id] ?? "", mime: assets.find((one) => one.id === id)?.data.mime ?? "" });
  await makeDeck({ film, title: "Slow & steady", actions, ...request }, type, target, { stage, fetch, workFolder: folder });
  return target;
};

const WIDTH = 640;
/**
 * How far apart two pictures are on average, of 255, once they are small enough to forgive a font. Both are PNGs, so no
 * version of FFmpeg has a choice about their colours.
 */
async function apart(a: string, b: string): Promise<number> {
  const small = (path: string) => ffmpeg(["-i", path, "-vf", "scale=64:36:flags=area,format=gray", "-frames:v", "1", "-f", "rawvideo", "-"]);
  const [one, two] = await Promise.all([small(a), small(b)]);
  return one.reduce((sum, value, index) => sum + Math.abs(value - (two[index] ?? 0)), 0) / one.length;
}

describe("a talk of ten clicks", async () => {
  const deck: ReadDeck = await readPptx(await make("pptx"));
  const { path: movie } = await bench(folder, files)(cutOf([]), assets, { film });
  /** The frame each slide stands for: where a clip starts, and where anything else comes to rest. */
  const frames = film.cues.map(({ at: end }, index) => (deck.slides[index]?.movie ? (film.cues[index - 1]?.at ?? -1) + 1 : end));

  it("has one slide for each click, each with its own notes", () => {
    assert.equal(film.cues.length, 10);
    assert.deepEqual(deck.slides.map(({ notes }) => notes), [
      ["[Wait for quiet]", "Good morning."], ["We are here to talk about water."], ["Look at the edge & not the middle."], [], ["Watch the pot."],
      ["It never boils."], ["And this is my kitchen."], [film.beats[7]?.line], [], ["That's all."],
    ]);
  });

  it("keeps words as words, which nobody has to type again", () => {
    assert.deepEqual(deck.slides.map(({ words }) => words.map(({ text }) => text)), [
      ["THE LONG BOIL"], ["THE LONG BOIL"], [], ["Nine < ten"], [], [], [], [film.beats[7]?.line], [], ["THANK YOU"],
    ]);
  });

  it("looks like the frame it was made from", async (test) => {
    const page = await browser.newPage({ viewport: { width: WIDTH, height: 360 } });
    const seen: string[] = [];
    for (const [index, slide] of deck.slides.entries()) {
      const [shown, wanted] = [at(`shown-${index}.png`), at(`wanted-${index}.png`)];
      await page.setContent(htmlOf(slide, deck, WIDTH));
      await page.screenshot({ path: shown });
      await ffmpeg(["-i", movie, "-vf", `select='eq(n,${frames[index]})',scale=flags=${EXACT},format=rgb24`, "-frames:v", "1", wanted]);
      const off = await apart(shown, wanted);
      seen.push(off.toFixed(1));
      assert(off < (slide.words.length > 0 ? 10 : 3), `Slide ${index + 1} is off by ${off.toFixed(1)} of 255.`);
    }
    test.diagnostic(`off by ${seen.join(", ")} of 255`);
  });

  it("plays each clip when its slide comes up, from where the last slide left it", async () => {
    const movies = deck.slides.flatMap(({ movie: clip }) => (clip ? [clip] : []));
    assert.equal(movies.length, 3);
    assert(movies.every(({ plays }) => plays));
    // The same file, once. The second half starts where the first stopped.
    const [first, second, phone] = movies;
    assert.equal(first?.name, second?.name);
    const [five, six] = [film.beats[4]?.frames ?? 0, film.beats[5]?.frames ?? 0];
    assert.equal(five + six, 240);
    assert.equal(first?.start, 0);
    assert.equal(second?.start, Math.round((five * 1000) / 24));
    assert.equal(second?.end, 0);
    const inside = async (name: string | undefined): Promise<string> => {
      const target = at(name?.split("/").at(-1) ?? "");
      await writeFile(target, deck.files.get(name ?? "") ?? "");
      return target;
    };
    assert.deepEqual(await readNumbers(await inside(first?.name)), Array.from({ length: 240 }, (_, frame) => frame));
    const made = await ffmpegCodec(await inside(phone?.name));
    assert.equal(made, "h264");
    assert.equal((await probe(await inside(first?.name))).hasSound, true);
    assert.equal((await probe(await inside(phone?.name))).picture?.height, 960);
  });

  it("points only at parts that are there, and names the type of each", () => {
    const types = deck.files.get("[Content_Types].xml")?.toString() ?? "";
    for (const [name, body] of deck.files) {
      const isNamed = types.includes(`PartName="/${name}"`) || /\.(rels|png|jpg|mp4)$/.test(name) || name.startsWith("[");
      assert(isNamed, `${name} has no type.`);
      if (!name.endsWith(".rels")) continue;
      const base = name.replace(/_rels\/[^/]+$/, "");
      for (const [, to = ""] of body.toString().matchAll(/Target="([^"]+)"/g)) {
        assert(deck.files.has(join(base, to)), `${name} points at ${to}.`);
      }
    }
  });

  it("prints to PDF with the same pages, and words that can be searched", async () => {
    const pdf = (await readFile(await make("pdf"))).toString("latin1");
    assert.equal(pdf.match(/\/Type\s*\/Page\b/g)?.length, 10);
    assert.match(pdf, /\/MediaBox\s*\[\s*0 0 (959|960)[\d.]* 540/);
    // A font that says which letter is which is what makes words searchable. Blank pages have none.
    assert.match(pdf, /\/ToUnicode/);
    assert(pdf.length > 100_000);
  });
});

async function ffmpegCodec(path: string): Promise<string> {
  const out = await run(tool("ffprobe"), ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", path]);
  return out.toString().trim();
}

it("is in the brand's own type and colors, and brings the typeface along", async () => {
  // Any TrueType file does. This one comes with the browser's tools.
  const tools = new URL("../node_modules/playwright-core/lib/vite/recorder/assets/", import.meta.url);
  const typeface = (await readdir(tools)).find((name) => name.endsWith(".ttf")) ?? "";
  await copyFile(new URL(typeface, tools), at("type.ttf"));
  files.type = at("type.ttf");
  const kit = entity("brand", "kit", { name: "Whistle", version: 1, logoAssetIds: [], fonts: ["Codicon"], colors: [{ name: "Paper", hex: "#FFF2DF" }, { name: "Ink", hex: "#241F1D" }], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] });
  const branded = talk.map((each) => (each.kind === "project" ? { ...each, data: { ...each.data, brandId: "kit" } } : each)) as Entity[];
  const own = buildFilm([...branded, ...assets, kit, { ...asset("type", { media: "document", mime: "font/ttf", name: "Codicon.ttf" }), projectId: null }], { projectId: "p" });
  const deck = await readPptx(await make("pptx", { film: own }));
  const last = deck.slides.at(-1);
  assert.match(last?.xml ?? "", /typeface="codicon"/);
  assert.equal(last?.words[0]?.color, "241F1D");
  // Words over a clip bring the ground they are read on.
  const sign = { sceneId: "s3", template: "lower-third", text: { name: "Two hours later" }, at: 0, frames: own.frames, id: "sign" };
  const signed = await readPptx(await make("pptx", { film: { ...own, overlays: [sign] } }));
  assert.match(signed.slides.find(({ movie }) => movie)?.xml ?? "", /<\/a:prstGeom><a:solidFill><a:srgbClr val="FFF2DF"\/>/);
  assert.match(deck.files.get("ppt/theme/theme1.xml")?.toString() ?? "", /<a:majorFont><a:latin typeface="codicon"\/>/);
  assert.match(deck.files.get("ppt/presentation.xml")?.toString() ?? "", /<p:embeddedFont><p:font typeface="codicon"\/><p:regular r:id="(rId\d+)"\/>/);
  const embedded = deck.files.get("ppt/fonts/font1.fntdata");
  const original = await readFile(at("type.ttf"));
  assert.equal(embedded?.readUInt32LE(0), embedded?.length);
  assert.deepEqual(embedded?.subarray(-original.length), original);
});

it("moves on by itself where the talk does", async () => {
  const quick = buildFilm(
    [...talk.slice(0, 1), ...assets, scene("q", "", "chart"), beat("q1", "q", "One,", { advance: { type: "auto" } }), beat("q2", "q", "two.", { frameAssetId: "square" })],
    { projectId: "p" },
  );
  const { slides } = await readPptx(await make("pptx", { film: quick }));
  assert.deepEqual(slides.map(({ after: wait, notes }) => [wait, notes]), [[1000, ["One,"]], [undefined, ["two."]]]);
});

it("shows a sign for as long as it is up, and a clip each time it plays", () => {
  const picture = { type: "still" as const, assetId: "chart" };
  const wide = (start: number) => ({ type: "video" as const, assetId: "wide", in: start, fit: "cover" as const });
  const base = { ...film, frames: 96, cues: [{ at: 95 }], beats: [], scenes: film.scenes.slice(0, 1) };
  const signed = planSlides({ ...base, segments: [{ id: "a", at: 0, frames: 96, picture }], overlays: [{ id: "s", at: 0, frames: 24, template: "lower-third", text: { name: "Now" } }] });
  assert.deepEqual(signed.map(({ signs, after: wait }) => [signs.length, wait]), [[1, 1000], [0, undefined]]);
  const cut = (...starts: number[]) => starts.map((start, index) => ({ id: `v${index}`, at: index * 24, frames: 24, picture: wide(start) }));
  const played = planSlides({ ...base, overlays: [], segments: [...cut(0, 0, 24), { id: "h", at: 72, frames: 24, picture: { ...wide(47), hold: true } }] });
  // It moves for two seconds, and then its last frame stays. Nobody hears it, because the film has no sound of it.
  assert.deepEqual(played.map(({ clip, after: wait }) => [clip?.picture.in, clip?.frames, clip?.isHeard, wait]), [[0, 24, false, 1000], [0, 48, false, undefined]]);
});

it("keeps a clip silent that he muted, and freezes one that has stopped", async () => {
  const quiet = { ...film, sounds: film.sounds.filter(({ assetId }) => assetId !== "wide") };
  const muted = await readPptx(await make("pptx", { film: quiet }));
  const target = at("muted.mp4");
  await writeFile(target, muted.files.get(muted.slides[4]?.movie?.name ?? "") ?? "");
  assert.equal((await probe(target)).hasSound, false);
  const frozen = { ...film, segments: film.segments.map((one) => (one.picture.type === "video" ? { ...one, picture: { ...one.picture, hold: true as const } } : one)) };
  const still = await readPptx(await make("pptx", { film: frozen }));
  assert(still.slides.every(({ movie }) => !movie));
});

it("says so when there is nothing in it", async () => {
  await assert.rejects(make("pptx", { film: buildFilm(talk.slice(0, 1)) }), /nothing in this talk/);
});
