import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { filmFromCut } from "../../apps/web/src/film/index.ts";
import { fxTag, type Section } from "../../apps/web/src/protocol/index.ts";
import { probe } from "../media/probe.ts";
import { makeProxy } from "../media/proxy.ts";
import { fxStackHash } from "../postfx/hash.ts";
import { ffmpeg } from "../tool.ts";
import { asset, bench, cutOf, decodeSound, frameHashes, SMALL } from "./bench.ts";
import { numberedClip, readNumbers, scratch, withCoverFirst } from "./helpers.ts";

const folder = await scratch();
const at = (name: string): string => join(folder, name);

await numberedClip(at("clip.mp4"), { frames: 300, width: 640, height: 360, tone: true });
await numberedClip(at("thirty.mp4"), { frames: 200, fps: 30, width: 640, height: 360 });
await numberedClip(at("tall.mp4"), { frames: 48, width: 360, height: 640 });
await ffmpeg(["-f", "lavfi", "-i", "mandelbrot=size=1280x720:rate=1", "-frames:v", "1", at("still.png")]);
await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=220:sample_rate=44100:duration=25", at("score.wav")]);

const assets = [
  asset("clip", { media: "video", mime: "video/mp4", frames: 300, fps: 24 }),
  asset("thirty", { media: "video", mime: "video/mp4", frames: 200, fps: 30 }),
  asset("tall", { media: "video", mime: "video/mp4", frames: 48, fps: 24 }),
  asset("still", { media: "image", mime: "image/png" }),
  asset("score", { media: "audio", mime: "audio/wav", durationMs: 25_000 }),
];
const render = bench(folder, { clip: at("clip.mp4"), thirty: at("thirty.mp4"), tall: at("tall.mp4"), still: at("still.png"), score: at("score.wav") });

const clip = (id: string, assetId: string, start: number, frames: number, fit: "cover" | "contain" = "cover"): Section => ({
  id, type: "clip", assetId, in: start, frames, fit, muted: true,
});
const title = (words: string): Section => ({ id: "title", type: "card", template: "title", text: { title: words }, frames: 72 });

/** Keeps every core working until it is disposed. */
function keepBusy(): Disposable {
  const burners = Array.from({ length: availableParallelism() }, () => spawn(process.execPath, ["-e", "for (;;);"]));
  return { [Symbol.dispose]: () => burners.forEach((burner) => burner.kill("SIGKILL")) };
}

/** Twenty seconds of clips, a moving still, a title and an end card, under a score. */
function twentySeconds(words: string) {
  const sections: Section[] = [
    { ...clip("open", "clip", 0, 96), muted: false } as Section,
    title(words),
    { id: "still", type: "still", assetId: "still", frames: 96, move: { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.3, y: 0.2, w: 0.5, h: 0.5 } } },
    clip("middle", "clip", 150, 120),
    { id: "end", type: "card", template: "end", text: { title: "Meatballs", tagline: "Out now", link: "alm.example" }, frames: 96 },
  ];
  const mix = { tracks: [], scores: [{ id: "s", name: "Hum", assetId: "score", rights: "cleared" as const }], activeScoreId: "s", duckDb: -10, targetLufs: -16 };
  return cutOf(sections, { mix });
}

describe("a twenty second cut", () => {
  it("decodes to the same frames every time, and a new title changes only its own", async (test) => {
    const first = await render(twentySeconds("Nobody looks up"), assets);
    assert.equal(first.frames, 480);
    const before = await frameHashes(first.path);
    assert.equal(before.length, 480);

    // A separate cache, so the second one is really made again. On a busy Mac, because that is when a
    // browser takes shortcuts.
    using busy = keepBusy();
    const again = await bench(await scratch(), { clip: at("clip.mp4"), still: at("still.png"), score: at("score.wav") })(twentySeconds("Nobody looks up"), assets);
    assert(again.sections.every((section) => !section.reused));
    assert.deepEqual(await frameHashes(again.path), before);
    assert.deepEqual(await decodeSound(again.path), await decodeSound(first.path));
    busy[Symbol.dispose]();

    const changed = await render(twentySeconds("Everybody looks up"), assets);
    assert.deepEqual(changed.sections.filter((section) => !section.reused).map((section) => section.id), ["title"]);
    const after = await frameHashes(changed.path);
    const moved = after.flatMap((hash, frame) => (hash === before[frame] ? [] : [frame]));
    assert(moved.length > 0 && moved.every((frame) => frame >= 96 && frame < 168), `Frames ${moved[0]} to ${moved.at(-1)} changed.`);
    test.diagnostic(`whole cut ${first.seconds.toFixed(2)} s, one new title ${changed.seconds.toFixed(2)} s, frames ${moved[0]} to ${moved.at(-1)} changed`);
  });
});

describe("a clip with effects", () => {
  it("is made again when its effects are others, and nothing else is", async () => {
    const own = await scratch();
    const files = { clip: at("clip.mp4"), fixed: at("clip.mp4"), still: at("still.png"), score: at("score.wav") };
    const cut = cutOf([clip("open", "clip", 0, 12), clip("shot", "fixed", 20, 12), title("Nobody looks up"), clip("end", "clip", 40, 12)]);
    const again = bench(own, files);
    const withEffects = (hash: string | undefined) => again(cut, [...assets, asset("fixed", { media: "video", mime: "video/mp4", frames: 300, fps: 24, ...(hash && { tags: ["post-fx", fxTag(hash)] }) })]);
    const made = async (hash: string | undefined): Promise<string[]> => (await withEffects(hash)).sections.filter(({ reused }) => !reused).map(({ id }) => id);
    assert.deepEqual(await made(undefined), ["open", "shot", "title", "end"]);
    const [one, other] = [fxStackHash({ nodes: [{ id: "a", type: "source", assetId: "clip" }], output: "a" }), fxStackHash({ nodes: [{ id: "a", type: "source", assetId: "clip" }], output: "a" }, [0, 4])];
    assert.deepEqual(await made(one), ["shot"]);
    assert.deepEqual(await made(one), []);
    assert.deepEqual(await made(other), ["shot"]);
  });
});

describe("clips", () => {
  it("plays exactly the frames it names, across a join in one file", async () => {
    const { path } = await render(cutOf([clip("a", "clip", 37, 30), clip("b", "clip", 100, 7), clip("c", "clip", 0, 3), clip("d", "clip", 107, 20)]), assets);
    const numbers = (from: number, count: number): number[] => Array.from({ length: count }, (_, n) => from + n);
    assert.deepEqual(await readNumbers(path), [...numbers(37, 30), ...numbers(100, 7), ...numbers(0, 3), ...numbers(107, 20)]);
  });

  it("plays the film and not its cover picture", async () => {
    await withCoverFirst(at("clip.mp4"), at("covered.mp4"));
    const covered = asset("covered", { media: "video", mime: "video/mp4", frames: 300, fps: 24 });
    const { path } = await bench(folder, { covered: at("covered.mp4") })(cutOf([clip("a", "covered", 40, 12)]), [covered]);
    assert.deepEqual(await readNumbers(path), Array.from({ length: 12 }, (_, n) => 40 + n));
  });

  it("holds the last frame when a clip runs out", async () => {
    const { path } = await render(cutOf([clip("a", "clip", 295, 12), clip("b", "clip", 0, 2)]), assets);
    assert.deepEqual(await readNumbers(path), [295, 296, 297, 298, 299, 299, 299, 299, 299, 299, 299, 299, 0, 1]);
  });

  it("shows a 30 fps file in a 24 fps film as the player does", async () => {
    const { path } = await render(cutOf([clip("a", "thirty", 0, 48), clip("b", "thirty", 50, 40)]), assets);
    const shown = (start: number, count: number): number[] => Array.from({ length: count }, (_, n) => Math.floor(((start + n) * 30) / 24 + 1e-6));
    assert.deepEqual(await readNumbers(path), [...shown(0, 48), ...shown(50, 40)]);
  });

  it("starts uneven phone footage on the frame its proxy shows there", async () => {
    await ffmpeg(["-i", at("clip.mp4"), "-an", "-vf", "select='not(eq(mod(n,9),4))',setpts=PTS+0.004*mod(N\\,3)/TB", "-fps_mode", "vfr", "-c:v", "libx264", at("phone.mp4")]);
    const { picture } = await probe(at("phone.mp4"));
    assert(picture);
    const { frames } = await makeProxy(at("phone.mp4"), at("phone-proxy.mp4"), picture, { silent: true });
    const shown = await readNumbers(at("phone-proxy.mp4"));
    const { path } = await bench(folder, { phone: at("phone.mp4") })(
      cutOf([clip("a", "phone", 130, 40)]),
      [asset("phone", { media: "video", mime: "video/mp4", frames, fps: 24 })],
    );
    assert.deepEqual(await readNumbers(path), shown.slice(130, 170));
  });

  it("crops to cover and adds bars to contain", async () => {
    const { path } = await render(cutOf([clip("a", "tall", 0, 2, "contain"), clip("b", "tall", 47, 1, "cover")]), assets);
    const raw = await ffmpeg(["-i", path, "-vf", "crop=20:360:0:0,scale=1:1,format=gray", "-fps_mode", "passthrough", "-f", "rawvideo", "-"]);
    assert((raw[0] ?? 255) < 20, "Bars are black.");
    // Frame 47 is 101111 in binary, lowest bit first, so its left edge is white.
    assert((raw[2] ?? 0) > 200, "Cover fills the width.");
  });
});

describe("another shape", () => {
  /** How red and how blue the finished picture is, from its middle. */
  const colorOf = async (path: string): Promise<{ red: number; blue: number }> => {
    const [red = 0, , blue = 0] = await ffmpeg(["-i", path, "-vf", "crop=iw/2:ih/2,scale=1:1,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"]);
    return { red, blue };
  };

  it("keeps the part of a clip and of a still that he chose", async () => {
    const halves = ["-f", "lavfi", "-i", "color=red:s=320x360:r=24,format=rgb24[a];color=blue:s=320x360:r=24,format=rgb24[b];[a][b]hstack"];
    await ffmpeg([...halves, "-frames:v", "24", "-pix_fmt", "yuv420p", "-c:v", "libx264", at("halves.mp4")]);
    await ffmpeg([...halves, "-frames:v", "1", at("halves.png")]);
    const both = [asset("halves", { media: "video", mime: "video/mp4", frames: 24, fps: 24 }), asset("photo", { media: "image", mime: "image/png" })];
    const tall = { ...SMALL, width: 202, height: 360 };
    const draw = bench(folder, { halves: at("halves.mp4"), photo: at("halves.png") });
    for (const [x, name] of [[0, "red"], [1, "blue"]] as const) {
      const focus = { x, y: 0.5 };
      const sections: Section[] = [{ ...clip("v", "halves", 0, 12), focus } as Section, { id: "s", type: "still", assetId: "photo", frames: 12, focus }];
      for (const section of sections) {
        const color = await colorOf((await draw(cutOf([section]), both, { look: tall })).path);
        assert(color[name] > 180 && color[name === "red" ? "blue" : "red"] < 80, `${section.type} at ${x} is ${JSON.stringify(color)}`);
      }
    }
  });
});

it("holds a clip on its first frame, puts a mark on a card, and lays the cut's own signs over a clip", async () => {
  const held = await render(cutOf([{ ...clip("a", "clip", 37, 5), hold: true } as Section, clip("b", "clip", 37, 2)]), assets);
  assert.deepEqual(await readNumbers(held.path), [37, 37, 37, 37, 37, 37, 38]);

  const card = (logoAssetId?: string): Section => ({ id: "m", type: "card", template: "mark", text: { title: "Al Dente" }, frames: 24, ...(logoAssetId && { logoAssetId }) });
  const [marked, bare] = [await render(cutOf([card("still")]), assets), await render(cutOf([card()]), assets)];
  assert.notDeepEqual(await frameHashes(marked.path), await frameHashes(bare.path));

  const plain = await frameHashes((await render(cutOf([clip("a", "clip", 0, 24)]), assets)).path);
  const signs = [{ id: "s", at: 12, frames: 6, template: "lower-third", text: { name: "Later" } }];
  const signed = await frameHashes((await render(cutOf([clip("a", "clip", 0, 24)], { signs }), assets)).path);
  assert.deepEqual(signed.slice(0, 12), plain.slice(0, 12));
  assert.notEqual(signed[16], plain[16]);
});

describe("a render beside its preview", () => {
  it("moves a still the way the player does", async () => {
    const box = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 };
    const whole = { x: 0, y: 0, w: 1, h: 1 };
    const still = (move?: { from: typeof box; to: typeof box }): Section => ({ id: "s", type: "still", assetId: "still", frames: 25, ...(move && { move }) });
    const { path } = await render(cutOf([still({ from: whole, to: box })]), assets);
    // Red, green and blue first. FFmpeg 6 takes the gray of a film from its bt709 brightness, and that of a PNG by the
    // bt601 rule, which is 11 of 255 apart on these colours. FFmpeg 8 uses the same rule for both.
    const grab = async (filter: string, source: string): Promise<Buffer> => ffmpeg(["-i", source, "-vf", `${filter},format=gbrp,scale=64:36:flags=area,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"]);
    // Smoothstep is halfway at its middle frame of 25, where 12 / 25 eases to 0.4700.
    const eased = 0.48 * 0.48 * (3 - 2 * 0.48);
    const side = 1 - 0.5 * eased;
    const expected = await grab(`crop=iw*${side}:ih*${side}:(iw-ow)/2:(ih-oh)/2`, at("still.png"));
    const actual = await grab("select='eq(n,12)'", path);
    const error = expected.reduce((sum, value, index) => sum + Math.abs(value - (actual[index] ?? 0)), 0) / expected.length;
    // The frames beside it are 6 off.
    assert(error < 2, `Off by ${error.toFixed(1)} of 255 on average.`);
  });

  it("goes on at the same pace in both halves of a moving still that was split", async () => {
    const pan = { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 } };
    const still = (id: string, frames: number, part: object): Section => ({ id, type: "still", assetId: "still", frames, move: { ...pan, ...part } });
    const [whole, split] = [
      await render(cutOf([still("a", 48, {})]), assets),
      await render(cutOf([still("a", 20, { offset: 0, frames: 48 }), still("b", 28, { offset: 20, frames: 48 })]), assets),
    ];
    assert.deepEqual([whole.frames, split.frames], [48, 48]);
    const picture = (path: string, frame: number): Promise<Buffer> =>
      ffmpeg(["-i", path, "-vf", `select='eq(n,${frame})',scale=64:36:flags=area,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"]);
    for (const frame of [10, 19, 20, 34, 47]) {
      const [one, two] = [await picture(whole.path, frame), await picture(split.path, frame)];
      const error = one.reduce((sum, value, index) => sum + Math.abs(value - (two[index] ?? 0)), 0) / one.length;
      assert(error < 1.5, `Frame ${frame} is off by ${error.toFixed(2)} of 255 on average.`);
    }
  });

  it("shows its cards and stills, not a layer that is still waiting", async () => {
    const still: Section = { id: "s", type: "still", assetId: "still", frames: 24 };
    const { path } = await render(cutOf([title("Bright"), still]), assets);
    const brightest = async (frame: number): Promise<number> => {
      const raw = await ffmpeg(["-i", path, "-vf", `select='eq(n,${frame})',format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"]);
      return raw.reduce((most, value) => Math.max(most, value), 0);
    };
    assert((await brightest(60)) > 200 && (await brightest(80)) > 200);
  });

  it("burns in a notice and captions, and says them only when asked", async () => {
    const cut = cutOf([clip("a", "clip", 0, 24)]);
    const plain = await frameHashes((await render(cut, assets)).path);
    const caption = { at: 6, frames: 6, text: "Hello there" };
    const captioned = await frameHashes((await render(cut, assets, { captions: [caption] })).path);
    // Later frames may be encoded a little differently, but what came before must not be.
    assert.deepEqual(captioned.slice(0, 6), plain.slice(0, 6));
    assert.notEqual(captioned[6], plain[6]);
    const marked = await frameHashes((await render(cut, assets, { notice: "TEMP" })).path);
    assert(marked.every((hash, frame) => hash !== plain[frame]));
  });

  it("lays signs over a clip, sliding in as they do in the player", async () => {
    const cut = cutOf([clip("a", "clip", 0, 24), clip("b", "clip", 24, 24)]);
    const plain = await frameHashes((await render(cut, assets)).path);
    const film = { ...filmFromCut(cut, [cut, ...assets]), overlays: [{ id: "s", at: 20, frames: 12, template: "lower-third", text: { name: "10:00 PM" } }] };
    const { path } = await render(cut, assets, { film });
    const signed = await frameHashes(path);
    const changed = signed.flatMap((hash, frame) => (hash === plain[frame] ? [] : [frame]));
    // Nothing before it changes, and it carries on across the join.
    assert((changed[0] ?? 0) >= 20);
    assert(changed.includes(24) && changed.includes(31));
    const edge = async (frame: number): Promise<number> => {
      const raw = await ffmpeg(["-i", path, "-vf", `select='eq(n,${frame})',crop=60:40:30:300,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"]);
      return raw.reduce((sum, value) => sum + value, 0) / raw.length;
    };
    assert.notEqual(Math.round(await edge(21)), Math.round(await edge(30)));
  });

  it("changes shape without changing length", async () => {
    const square = { ...SMALL, width: 360, height: 360 };
    const { path, frames } = await render(twentySeconds("Square"), assets, { look: square });
    assert.equal(frames, 480);
    assert.equal((await frameHashes(path)).length, 480);
  });
});

it("says so when there is nothing to render", async () => {
  await assert.rejects(render(cutOf([]), assets), /nothing in this cut/);
});
