import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { type Film, filmFromCut } from "../../apps/web/src/film/index.ts";
import type { DataOf, Mix } from "../../apps/web/src/protocol/index.ts";
import { loudnessGain, measureLoudness, PEAK_LIMIT_DB, setLoudness } from "../cut/loudness.ts";
import { audibleClips, mixFilm, SAMPLE_RATE, sampleAt } from "../cut/mix.ts";
import { renderStems } from "../cut/stems.ts";
import { asset, bench, cutOf, decodeSound, QUIET_MIX } from "./bench.ts";
import { scratch } from "./helpers.ts";

const folder = await scratch();

/** One channel at 48 kHz. */
async function wav(name: string, length: number, value: (sample: number) => number): Promise<string> {
  const { toWav } = await import("../voice/sound.ts");
  const path = join(folder, name);
  await writeFile(path, toWav({ rate: SAMPLE_RATE, samples: Float32Array.from({ length }, (_, n) => value(n)) }));
  return path;
}

const files: Record<string, string> = {
  flat: await wav("flat.wav", SAMPLE_RATE * 10, () => 0.5),
  click: await wav("click.wav", SAMPLE_RATE, (n) => (n === 0 ? 0.9 : 0)),
  tone: await wav("tone.wav", SAMPLE_RATE * 10, (n) => 0.1 * Math.sin((n * 2 * Math.PI * 1000) / SAMPLE_RATE)),
};
const assets = Object.keys(files).map((id) => asset(id, { media: "audio", mime: "audio/wav", durationMs: 10_000 }));

type Track = Mix["tracks"][number];
const track = (id: string, role: Track["role"], clips: Partial<Track["clips"][number]>[], extra: Partial<Track> = {}): Track => ({
  id, role, name: id, gainDb: 0, muted: false, solo: false, ...extra,
  clips: clips.map((clip) => ({ assetId: "flat", at: 0, in: 0, frames: 24, gainDb: 0, fadeIn: 0, fadeOut: 0, ...clip })),
});

function filmOf(mix: Partial<Mix>, frames = 240): Film {
  const card = { id: "c", type: "card" as const, template: "title", text: {}, frames };
  const cut = cutOf([card], { mix: { ...QUIET_MIX, ...mix } as DataOf<"cut">["mix"] });
  return filmFromCut(cut, [cut, ...assets]);
}

async function mixed(mix: Partial<Mix>): Promise<(frame: number) => number> {
  const film = filmOf(mix);
  const sound = await mixFilm(film, audibleClips(film), async (id) => files[id] ?? "");
  assert.equal(sound.length, sampleAt(film.frames, film.fps) * 2);
  return (frame) => sound[sampleAt(frame, 24) * 2] ?? Number.NaN;
}

const near = (actual: number, expected: number, message?: string): void =>
  assert(Math.abs(actual - expected) < 0.002, `${message ?? "Level"}: ${actual} is not ${expected}`);

describe("the mix", () => {
  it("puts a sound on its exact sample and stops it dead", async () => {
    const film = filmOf({ tracks: [track("fx", "effects", [{ assetId: "click", at: 37 }, { assetId: "flat", at: 100, frames: 10 }])] });
    const sound = await mixFilm(film, audibleClips(film), async (id) => files[id] ?? "");
    assert.equal(sound.findIndex((value) => value > 0.5), sampleAt(37, 24) * 2);
    assert(Math.abs(sound[sampleAt(100, 24) * 2] ?? 0) > 0.49, "It starts at full level.");
    assert(sound.subarray(sampleAt(110, 24) * 2, sampleAt(140, 24) * 2).every((value) => value === 0), "Nothing is left after a hard stop.");
  });

  it("applies gains and straight fades", async () => {
    const level = await mixed({ tracks: [track("fx", "effects", [{ frames: 100, gainDb: -6, fadeIn: 20, fadeOut: 40 }], { gainDb: -6 })] });
    const full = 0.5 * 10 ** (-12 / 20);
    near(level(0), 0);
    near(level(10), full / 2);
    near(level(50), full);
    near(level(80), full / 2);
    near(level(100), 0);
  });

  it("lets mute win and solo silence the rest, the score too", async () => {
    const scores = [{ id: "s", name: "", assetId: "flat", rights: "cleared" as const }];
    const quiet = await mixed({ tracks: [track("a", "effects", [{}], { muted: true, solo: true }), track("b", "effects", [{}])], scores, activeScoreId: "s" });
    near(quiet(12), 0);
    const both = await mixed({ tracks: [track("a", "effects", [{}])], scores, activeScoreId: "s" });
    near(both(12), 1);
    near(both(48), 0.5);
  });

  it("plays only the chosen score, and ducks it under speech", async () => {
    const scores = ["flat", "tone"].map((assetId) => ({ id: assetId, name: "", assetId, rights: "cleared" as const }));
    // The voice is silent here, so what is left is the music alone.
    const voice = track("v", "voice", [{ assetId: "click", in: 1, at: 100, frames: 20 }]);
    const level = await mixed({ tracks: [voice], scores, activeScoreId: "flat", duckDb: -12 });
    const low = 0.5 * 10 ** (-12 / 20);
    near(level(90), 0.5);
    near(level(98), (0.5 + low) / 2, "Halfway down");
    near(level(100), low, "Down by the first word");
    near(level(119), low);
    near(level(126), (0.5 + low) / 2, "Halfway back");
    near(level(140), 0.5);
  });

  it("stops the score dead where he said, and gives it a level of its own", async () => {
    const scores = [{ id: "a", name: "A", assetId: "flat", rights: "cleared" as const }];
    const level = await mixed({ scores, activeScoreId: "a", stops: [{ at: 48, frames: 24 }], tracks: [track("score", "music", [], { gainDb: -6.0206 })] });
    near(level(40), 0.25, "Turned down by half");
    near(level(48), 0, "Silent from the frame he chose");
    near(level(70), 0, "Still silent");
    near(level(73), 0.25, "Back again");
    const muted = await mixed({ scores, activeScoreId: "a", tracks: [track("score", "music", [], { muted: true })] });
    near(muted(40), 0, "Muted");
  });

  it("leaves the dialogue alone when the music changes", async () => {
    const dialogue = track("d", "dialogue", [{ assetId: "tone", at: 10, frames: 100 }]);
    const clips = (active: string) => audibleClips(filmOf({
      tracks: [dialogue], activeScoreId: active,
      scores: [{ id: "one", name: "", assetId: "flat", rights: "cleared" }, { id: "two", name: "", assetId: "tone", rights: "cleared" }],
    }));
    const speech = (active: string) => clips(active).filter((clip) => !clip.ducked);
    assert.deepEqual(speech("one"), speech("two"));
    assert.equal(clips("one").length, 2);
  });
});

it("splits into stems that add up to the mix", async () => {
  const film = filmOf({
    tracks: [track("v", "voice", [{ assetId: "tone", at: 20, frames: 60 }]), track("fx", "effects", [{ assetId: "tone", at: 60, frames: 40, gainDb: -3 }]), track("off", "effects", [{ assetId: "flat" }], { muted: true })],
    scores: [{ id: "s", name: "", assetId: "tone", rights: "cleared" }], activeScoreId: "s", duckDb: -12,
  });
  const fileOf = async (id: string): Promise<string> => files[id] ?? "";
  const stems = await renderStems(film, -23, folder, fileOf);
  assert.deepEqual(stems.map(({ stem }) => stem), ["dialogue", "effects", "music"]);
  const mix = await mixFilm(film, audibleClips(film), fileOf);
  const gain = await loudnessGain(mix, -23);
  const sounds = await Promise.all(stems.map(({ path }) => decodeSound(path)));
  assert(sounds.every((sound) => sound.length === mix.length));
  for (let at = 0; at < mix.length; at += 997) near(sounds.reduce((sum, sound) => sum + (sound[at] ?? 0), 0), (mix[at] ?? 0) * gain);
  // Asking for more than fits turns every stem up by the same smaller amount, and none clips.
  const loud = await Promise.all((await renderStems(film, 0, folder, fileOf)).map(({ path }) => decodeSound(path)));
  assert(loud.every((sound) => sound.every((value) => Math.abs(value) < 0.9)));
  assert.deepEqual(await renderStems(filmOf({}), -16, folder, fileOf), []);
});

describe("loudness", () => {
  const stereo = (value: (sample: number) => number, seconds = 6): Float32Array =>
    Float32Array.from({ length: SAMPLE_RATE * 2 * seconds }, (_, n) => value(n >> 1));
  const sine = (n: number): number => Math.sin((n * 2 * Math.PI * 440) / SAMPLE_RATE);

  it("reaches the target", async () => {
    const { lufs } = await measureLoudness(await setLoudness(stereo((n) => sine(n) * 0.02), -16));
    assert(Math.abs(lufs + 16) < 0.3, `${lufs} LUFS`);
  });

  it("holds true peaks down when the target asks for more than fits", async () => {
    // Mostly quiet with loud bursts, like a shout in a whispered scene.
    const spiky = stereo((n) => sine(n) * (n % 24_000 < 1200 ? 0.9 : 0.05), 10);
    const after = await measureLoudness(await setLoudness(spiky, -14));
    assert(after.peakDb <= PEAK_LIMIT_DB + 0.1, `${after.peakDb} dB`);
    assert(Math.abs(after.lufs + 14) < 1.5, `${after.lufs} LUFS`);
  });

  it("leaves silence and a finished mix as they are", async () => {
    const silence = stereo(() => 0);
    assert.equal(await setLoudness(silence, -16), silence);
    const done = await setLoudness(stereo((n) => sine(n) * 0.02), -16);
    assert.equal(await setLoudness(done, -16), done);
  });
});

it("keeps sound in step with the picture in the finished file", async () => {
  const card = { id: "c", type: "card" as const, template: "title", text: { title: "Tick" }, frames: 240 };
  const mix = { ...QUIET_MIX, targetLufs: -40, tracks: [track("fx", "effects", [{ assetId: "click", at: 120 }])] };
  const { path } = await bench(folder, files)(cutOf([card], { mix }), assets);
  const sound = await decodeSound(path);
  let loudest = 0;
  sound.forEach((value, index) => { if (Math.abs(value) > Math.abs(sound[loudest] ?? 0)) loudest = index; });
  assert(Math.abs((loudest >> 1) - sampleAt(120, 24)) <= 2, `Off by ${(loudest >> 1) - sampleAt(120, 24)} samples.`);
});
