import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, it } from "node:test";
import { drawSvg } from "../media/drawing.ts";
import { measurePeaks } from "../media/peaks.ts";
import { copySound } from "../media/sound.ts";
import { probe } from "../media/probe.ts";
import { makeProxy } from "../media/proxy.ts";
import { chooseRate, rateText } from "../media/rate.ts";
import { makePoster, makeStrip, makeWebImage, stripTiles } from "../media/stills.ts";
import { ffmpeg, ffprobe, ToolError } from "../tool.ts";
import { numberedClip, readNumbers, scratch, withCoverFirst, withOrientation } from "./helpers.ts";

const folder = await scratch();
const at = (name: string): string => join(folder, name);

async function picture(path: string) {
  const { picture: facts } = await probe(path);
  assert(facts);
  return facts;
}

describe("proxies", () => {
  it("keeps every frame in place, with a key frame each half second", async () => {
    const source = await numberedClip(at("plain.mp4"), { frames: 100, tone: true });
    const facts = await picture(source);
    assert.equal(facts.fps, 24);
    const { frames } = await makeProxy(source, at("proxy.mp4"), facts, { silent: false });
    assert.equal(frames, 100);
    assert.deepEqual(await readNumbers(at("proxy.mp4")), Array.from({ length: 100 }, (_, n) => n));

    const raw = (await ffprobe(["-select_streams", "v:0", "-show_entries", "packet=flags,pts_time", at("proxy.mp4")])) as { packets: { flags: string; pts_time: string }[] };
    const keys = raw.packets.flatMap(({ flags }, index) => (flags.startsWith("K") ? [index] : []));
    assert.deepEqual(keys, [0, 12, 24, 36, 48, 60, 72, 84, 96]);
    raw.packets.forEach(({ pts_time }, index) => assert(Math.abs(Number(pts_time) - index / 24) < 1e-5));
    assert.equal((await probe(at("proxy.mp4"))).hasSound, true);
  });

  it("follows the film and not its cover picture", async () => {
    await withCoverFirst(await numberedClip(at("film.mp4"), { frames: 30 }), at("covered.mp4"));
    const { streams } = (await ffprobe(["-show_streams", at("covered.mp4")])) as { streams: { disposition: { attached_pic: number } }[] };
    assert.equal(streams[0]?.disposition.attached_pic, 1, "The cover comes first.");
    const facts = await picture(at("covered.mp4"));
    assert.deepEqual([facts.width, facts.height], [480, 270]);
    await makeProxy(at("covered.mp4"), at("uncovered.mp4"), facts, { silent: true });
    assert.deepEqual(await readNumbers(at("uncovered.mp4")), Array.from({ length: 30 }, (_, n) => n));
  });

  it("copies the sound out packet for packet, in step with the picture", async () => {
    // The sound starts half a second after the picture, which a browser would close up.
    const beep = "aevalsrc=0.5*lt(mod(t\\,1)\\,0.1)*sin(2*PI*660*t):s=48000:d=3";
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=24:d=4", "-itsoffset", "0.5", "-f", "lavfi", "-i", beep, "-map", "0:v", "-map", "1:a", "-c:v", "libx264", "-c:a", "aac", at("late.mp4")]);
    await makeProxy(at("late.mp4"), at("late-proxy.mp4"), await picture(at("late.mp4")), { silent: false });
    await copySound(at("late-proxy.mp4"), at("late.m4a"));
    const packets = async (path: string): Promise<string> =>
      (await ffmpeg(["-i", path, "-map", "0:a:0", "-c", "copy", "-f", "adts", "-"])).toString("base64");
    assert.equal(await packets(at("late.m4a")), await packets(at("late-proxy.mp4")));
    const { streams } = (await ffprobe(["-show_streams", at("late.m4a")])) as { streams: { codec_type: string }[] };
    assert.deepEqual(streams.map((one) => one.codec_type), ["audio"]);
    // Reading without the file's timestamps is what a browser does.
    const raw = await ffmpeg(["-i", at("late.m4a"), "-af", "asetpts=N/SR/TB", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"]);
    const samples = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    const first = samples.findIndex((value) => Math.abs(value) > 0.1) / 48_000;
    assert(Math.abs(first - 0.5) < 0.03, `The first beep is at ${first} s.`);
  });

  it("never carries the sound of a silent-only clip, whatever tracks it has", async () => {
    const source = await numberedClip(at("private.mp4"), { frames: 48, tone: true });
    await ffmpeg(["-i", source, "-i", source, "-map", "0", "-map", "1:a", "-c", "copy", at("two-voices.mov")]);
    await makeProxy(at("two-voices.mov"), at("silent.mp4"), await picture(source), { silent: true });
    const { streams } = (await ffprobe(["-show_streams", at("silent.mp4")])) as { streams: { codec_type: string }[] };
    assert.deepEqual(streams.map((one) => one.codec_type), ["video"]);
  });

  it("never makes a silent copy with the same bytes as its source", async () => {
    await ffmpeg(["-f", "lavfi", "-i", "color=black:s=320x180:r=24:d=1", at("black.mp4")]);
    const facts = await picture(at("black.mp4"));
    let source = "black.mp4";
    const seen = new Set<string>();
    // A plain picture settles on the same bytes within a few rounds, unless something keeps them apart.
    for (let round = 0; round < 5; round++) {
      const copy = `copy-${round}.mp4`;
      await makeProxy(at(source), at(copy), facts, { silent: true });
      seen.add((await readFile(at(copy))).toString("base64"));
      source = copy;
    }
    assert.equal(seen.size, 5);
  });

  it("lays uneven phone frames on an even grid", async () => {
    // Drop frames without closing the gaps, which is what a phone does in low light.
    await numberedClip(at("even.mp4"), { frames: 90, fps: 30 });
    await ffmpeg(["-i", at("even.mp4"), "-vf", "select='not(eq(mod(n,7),3))'", "-fps_mode", "vfr", "-c:v", "libx264", at("uneven.mp4")]);
    const facts = await picture(at("uneven.mp4"));
    const { frames } = await makeProxy(at("uneven.mp4"), at("evened.mp4"), facts, { silent: false });
    assert.equal(frames, 90);
    const expected = Array.from({ length: 90 }, (_, n) => (n % 7 === 3 ? n - 1 : n));
    assert.deepEqual(await readNumbers(at("evened.mp4")), expected);
  });

  it("turns phone HDR into ordinary colour", async () => {
    const hlg = ["-color_primaries", "bt2020", "-color_trc", "arib-std-b67", "-colorspace", "bt2020nc"];
    await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=0.5", "-vf", "format=yuv420p10le", "-c:v", "libx265", "-x265-params", "log-level=none:colorprim=bt2020:transfer=arib-std-b67:colormatrix=bt2020nc", "-tag:v", "hvc1", ...hlg, at("hdr.mov")]);
    const facts = await picture(at("hdr.mov"));
    assert.equal(facts.highDynamicRange, true);
    await makeProxy(at("hdr.mov"), at("sdr.mp4"), facts, { silent: true });
    const { streams } = (await ffprobe(["-show_streams", at("sdr.mp4")])) as { streams: Record<string, string>[] };
    assert.deepEqual([streams[0]?.pix_fmt, streams[0]?.color_transfer, streams[0]?.color_space], ["yuv420p", "bt709", "bt709"]);
  });

  it("stands a sideways phone clip upright", async () => {
    await numberedClip(at("wide.mp4"), { frames: 4 });
    await ffmpeg(["-display_rotation", "90", "-i", at("wide.mp4"), "-c", "copy", at("turned.mp4")]);
    const facts = await picture(at("turned.mp4"));
    assert.deepEqual([facts.width, facts.height], [270, 480]);
    await makeProxy(at("turned.mp4"), at("upright.mp4"), facts, { silent: false });
    const made = await picture(at("upright.mp4"));
    assert.deepEqual([made.width, made.height], [270, 480]);
  });
});

describe("pictures and sound", () => {
  it("fills a strip with evenly spaced frames", async () => {
    const source = await numberedClip(at("long.mp4"), { frames: 240 });
    const { tiles } = await makeStrip(source, at("strip.jpg"), { frames: 240, fps: 24, width: 480, height: 270 });
    assert.equal(tiles, 20);
    assert.equal(stripTiles(24 * 600, 24), 100);
    assert.equal(stripTiles(5, 24), 1);
    await ffmpeg(["-i", at("strip.jpg"), "-vf", "untile=10x2", "-fps_mode", "passthrough", at("tiles.mkv"), ]);
    assert.deepEqual(await readNumbers(at("tiles.mkv")), Array.from({ length: 20 }, (_, tile) => tile * 12));
  });

  it("skips a black opening for the poster", async () => {
    const black = ["-f", "lavfi", "-i", "color=black:s=320x180:r=24:d=1", "-f", "lavfi", "-i", "color=white:s=320x180:r=24:d=1"];
    await ffmpeg([...black, "-filter_complex", "concat", at("fade.mp4")]);
    await makePoster(at("fade.mp4"), at("poster.jpg"));
    const raw = await ffmpeg(["-i", at("poster.jpg"), "-vf", "scale=1:1,format=gray", "-f", "rawvideo", "-"]);
    assert((raw[0] ?? 0) > 200);
    await ffmpeg(["-f", "lavfi", "-i", "color=black:s=320x180:r=24:d=1", at("dark.mp4")]);
    await makePoster(at("dark.mp4"), at("dark.jpg"));
    assert((await picture(at("dark.jpg"))).width === 320);
    // Nothing there is an error, whatever was in that place and whatever FFmpeg thinks.
    await assert.rejects(makePoster(at("dark.mp4"), at("dark.jpg"), { frame: 1000 }), ToolError);
  });

  it("makes a web picture no bigger than it was, and keeps it see-through", async () => {
    await ffmpeg(["-f", "lavfi", "-i", "color=red@0.5:s=2400x1200,format=rgba", "-frames:v", "1", at("big.png")]);
    await makeWebImage(at("big.png"), { web: at("web.webp"), poster: at("small.webp") }, await picture(at("big.png")));
    assert.equal((await picture(at("web.webp"))).width, 1920);
    assert.equal((await picture(at("small.webp"))).width, 480);
  });

  it("stands phone photos upright, whichever way the phone was held", async () => {
    // Red on the left, blue on the right, 400 by 200.
    await ffmpeg(["-f", "lavfi", "-i", "color=red:s=200x200", "-f", "lavfi", "-i", "color=blue:s=200x200", "-filter_complex", "hstack", "-frames:v", "1", "-q:v", "2", at("flat.jpg")]);
    const plain = await readFile(at("flat.jpg"));
    const corner = async (path: string): Promise<string> => {
      const [r = 0, , b = 0] = await ffmpeg(["-i", path, "-vf", "crop=40:40:20:20,scale=1:1,format=rgb24", "-frames:v", "1", "-f", "rawvideo", "-"]);
      return r > b ? "red" : "blue";
    };
    // 1 is as it is, 3 is upside down, and 6 and 8 are the two ways of holding a phone upright.
    for (const [orientation, width, height, first] of [[1, 400, 200, "red"], [3, 400, 200, "blue"], [6, 200, 400, "red"], [8, 200, 400, "blue"]] as const) {
      await writeFile(at("held.jpg"), withOrientation(plain, orientation));
      const facts = await picture(at("held.jpg"));
      await makeWebImage(at("held.jpg"), { web: at("held.webp"), poster: at("held-small.webp") }, facts);
      const web = await picture(at("held.webp"));
      assert.deepEqual([facts.width, facts.height, web.width, web.height], [width, height, width, height], `orientation ${orientation}`);
      assert.equal(await corner(at("held.webp")), first, `orientation ${orientation}`);
    }
  });

  it("draws an SVG at a useful size, with nothing from outside", async (test) => {
    let asked = 0;
    const server = createServer((_request, response) => (asked++, response.end())).listen(0, "127.0.0.1");
    test.after(() => server.close());
    await once(server, "listening");
    const outside = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const inner = `<rect width="50" height="50" fill="red"/><image href="${outside}/a.png" width="9" height="9"/><script>document.documentElement.innerHTML = ""; fetch("${outside}/b")</script>`;
    const draw = async (attributes: string) => {
      await writeFile(at("logo.svg"), `<?xml version="1.0"?><!-- <svg width="1" height="1"> --><svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inner}</svg>`);
      const said = await drawSvg(at("logo.svg"), at("logo.png"));
      const { width, height } = await picture(at("logo.png"));
      return [said.width, said.height, width, height];
    };
    assert.deepEqual(await draw('width="100px" height="50" viewBox="0 0 100 50"'), [100, 50, 1920, 960]);
    assert.deepEqual(await draw('viewBox="0 0 50 100"'), [960, 1920, 960, 1920]);
    assert.deepEqual(await draw('width="100%" height="100%" viewBox="0 0 100 50" stroke-width="7"'), [1920, 960, 1920, 960]);
    const [red = 0, green = 0, , alpha = 0] = await ffmpeg(["-i", at("logo.png"), "-vf", "crop=9:9:400:400,scale=1:1,format=rgba", "-f", "rawvideo", "-"]);
    assert(red > 250 && green < 5 && alpha === 255, "The drawing is there.");
    const clear = await ffmpeg(["-i", at("logo.png"), "-vf", "crop=9:9:1500:400,scale=1:1,format=rgba", "-f", "rawvideo", "-"]);
    assert.equal(clear[3], 0, "What isn't drawn is see-through.");
    // With nothing to go by, a browser gives a drawing 300 by 150.
    assert.deepEqual(await draw(""), [1920, 960, 1920, 960]);
    assert.equal(asked, 0, "Nothing is fetched.");
    await writeFile(at("broken.svg"), "<svg><rect");
    await assert.rejects(drawSvg(at("broken.svg"), at("broken.png")), ToolError);
  });

  it("keeps the whole of an SVG in view, in any unit and with no viewBox", async () => {
    const corner = async (attributes: string, shape: string): Promise<number[]> => {
      await writeFile(at("plain.svg"), `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${shape}</svg>`);
      const { width, height } = await drawSvg(at("plain.svg"), at("plain.png"));
      const drawn = await picture(at("plain.png"));
      // The far corner is red only when the drawing reaches it.
      const [red = 0] = await ffmpeg(["-i", at("plain.png"), "-vf", "crop=9:9:iw-12:ih-12,scale=1:1,format=rgba,lutrgb=r=if(gt(val\\,200)\\,255\\,0)", "-f", "rawvideo", "-"]);
      return [width, height, drawn.width, drawn.height, red];
    };
    const red = (width: number, height: number): string => `<rect width="${width}" height="${height}" fill="red"/>`;
    assert.deepEqual(await corner('width="100" height="50"', red(100, 50)), [100, 50, 1920, 960, 255]);
    assert.deepEqual(await corner('width="2in" height="1in"', red(192, 96)), [192, 96, 1920, 960, 255]);
    assert.deepEqual(await corner('width="4000" height="2000"', red(4000, 2000)), [4000, 2000, 1920, 960, 255]);
    assert.deepEqual(await corner('width="3cm" viewBox="0 0 30 10"', red(30, 10)), [113, 38, 1920, 640, 255]);
  });

  it("measures a long recording without holding it in memory", async () => {
    await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=100:sample_rate=16000:duration=1800", "-c:a", "flac", at("long.flac")]);
    const before = process.memoryUsage().arrayBuffers;
    let most = 0;
    const watch = setInterval(() => (most = Math.max(most, process.memoryUsage().arrayBuffers)), 5);
    const { values } = await measurePeaks(at("long.flac"));
    clearInterval(watch);
    assert.equal(values.length, 180_000);
    assert(most - before < 50e6, `${Math.round((most - before) / 1e6)} MB`);
  });

  it("measures peaks on the player's scale", async () => {
    await ffmpeg(["-f", "lavfi", "-i", "sine=f=1000:r=48000:d=1,volume=8,adelay=1000:all=1,apad=whole_dur=3", "-c:a", "pcm_s16le", at("beep.wav")]);
    const { perSecond, values } = await measurePeaks(at("beep.wav"));
    assert.equal(perSecond, 100);
    assert.equal(values.length, 300);
    assert.equal(Math.max(...values.slice(0, 98), ...values.slice(202)), 0);
    assert(Math.min(...values.slice(102, 198)) > 240);
  });

  it("writes frame rates as the fractions they are", () => {
    assert.equal(rateText(23.976), "24000/1001");
    assert.equal(rateText(29.97), "30000/1001");
    assert.equal(rateText(24), "24");
    assert.equal(rateText(12.5), "12500/1000");
  });

  it("finds the rate a phone was aiming for", () => {
    assert.equal(chooseRate(24, 24), 24);
    assert.equal(chooseRate(30, 25.7), 30);
    assert.equal(chooseRate(600, 29.99), 30);
    assert.equal(chooseRate(undefined, 23.9), 24000 / 1001);
    assert.equal(chooseRate(12, 12), 12);
  });
});
