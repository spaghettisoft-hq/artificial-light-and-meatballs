/**
 * Makes throwaway media for the player lab and its tests. Nothing here is real footage.
 *
 *   node scripts/make-test-media.mjs [--force]
 *
 * Every video frame carries a barcode of its clip and frame number, so a test can
 * read which frame is really on screen. Every second starts with a short beep.
 * Barcode: 20 cells along the bottom, left to right:
 *   on, off, 4 bits of clip (high first), 12 bits of frame, parity, on.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { probe } from "../../../engines/media/probe.ts";
import { makeProxy } from "../../../engines/media/proxy.ts";
import { copySound } from "../../../engines/media/sound.ts";

const run = promisify(execFile);
const OUT = join(import.meta.dirname, "../.run/player-lab");
const FPS = 24;
const CELL = 40;
const VERSION = 2;

if (process.argv.includes("--force")) await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const manifestPath = join(OUT, "manifest.json");
if (existsSync(manifestPath)) {
  const old = JSON.parse(await readFile(manifestPath, "utf8"));
  if (old.version === VERSION) {
    console.log(`Test media is ready in ${OUT}`);
    process.exit(0);
  }
}

const ffmpeg = (...args) => run("ffmpeg", ["-v", "error", "-y", ...args.map(String)]);
const PALETTES = [
  ["0x1b2a49", "0xc97b4a"],
  ["0x2b1b3d", "0xd1495b"],
  ["0x0f3d3e", "0xe2b659"],
  ["0x3b2314", "0x7fa99b"],
  ["0x14213d", "0x8fb8de"],
  ["0x3d0f1e", "0xe07a5f"],
  ["0x20302a", "0xb5c99a"],
  ["0x2d2a32", "0xd9a5b3"],
];

function barcode(clip, width, height) {
  const cell = Math.round((CELL * width) / 1280);
  const x0 = Math.round((width - 20 * cell) / 2);
  const y = height - Math.round(cell * 1.5);
  const box = (index, enable) =>
    `drawbox=x=${x0 + index * cell}:y=${y}:w=${cell}:h=${cell}:color=white:t=fill` +
    (enable ? `:enable='${enable}'` : "");
  const boxes = [`drawbox=x=${x0 - cell / 2}:y=${y - cell / 4}:w=${21 * cell}:h=${cell * 1.5}:color=black:t=fill`];
  boxes.push(box(0), box(19));
  for (let bit = 0; bit < 4; bit++) if ((clip >> (3 - bit)) & 1) boxes.push(box(2 + bit));
  const ones = [];
  for (let bit = 0; bit < 12; bit++) {
    const size = 2 ** (11 - bit);
    const test = `gte(mod(n,${size * 2}),${size})`;
    ones.push(test);
    boxes.push(box(6 + bit, test));
  }
  boxes.push(box(18, `eq(mod(${ones.join("+")},2),1)`));
  return boxes.join(",");
}

async function video(name, { clip, seconds, width = 1280, height = 720, label = name, tone = 660 }) {
  const [a, b] = PALETTES[clip % PALETTES.length];
  const font = Math.round(height / 5);
  const picture =
    `gradients=s=${width}x${height}:r=${FPS}:d=${seconds}:c0=${a}:c1=${b}:n=2:speed=0.02:seed=${clip + 1}`;
  const text =
    `drawtext=text='%{frame_num}':x=(w-tw)/2:y=(h-th)/2-${font / 4}:fontsize=${font}:fontcolor=white,` +
    `drawtext=text='${label}':x=(w-tw)/2:y=h*0.68:fontsize=${Math.round(font / 4)}:fontcolor=white@0.7`;
  const beep = `aevalsrc='if(lt(mod(t,1),0.08),0.4*sin(2*PI*${tone}*t),0)':s=48000:d=${seconds}`;
  await ffmpeg(
    "-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", beep,
    "-vf", `${text},${barcode(clip, width, height)}`,
    "-frames:v", seconds * FPS, "-c:v", "libx264", "-preset", "veryfast", "-crf", 23,
    "-g", 12, "-bf", 0, "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
    "-movflags", "+faststart", join(OUT, `${name}.mp4`),
  );
  await ffmpeg("-ss", 1, "-i", join(OUT, `${name}.mp4`), "-frames:v", 1, "-vf", "scale=-2:180", join(OUT, `${name}.jpg`));
  return { file: `${name}.mp4`, media: "video", mime: "video/mp4", width, height, frames: seconds * FPS, fps: FPS, durationMs: seconds * 1000, posterFile: `${name}.jpg` };
}

/**
 * Two minutes and twenty seconds with a beep on every second, prepared by the worker's own code. WebKit
 * hears only the first part of such a file, so its sound is also a file of its own.
 */
async function prepared(name, seconds) {
  const beep = "if(lt(mod(t,1),0.08),0.4*sin(2*PI*660*t),0)";
  const original = join(OUT, `${name}-original.mp4`);
  await ffmpeg(
    "-f", "lavfi", "-i", `testsrc2=s=1280x720:r=${FPS}:d=${seconds}`, "-f", "lavfi", "-i", `aevalsrc='${beep}|${beep}':s=48000:d=${seconds}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-crf", 30, "-c:a", "aac", "-b:a", "160k", original,
  );
  const { picture } = await probe(original);
  const { frames } = await makeProxy(original, join(OUT, `${name}.mp4`), picture, { silent: false });
  await copySound(join(OUT, `${name}.mp4`), join(OUT, `${name}.m4a`));
  await rm(original);
  return { file: `${name}.mp4`, media: "video", mime: "video/mp4", width: 1280, height: 720, frames, fps: FPS, durationMs: seconds * 1000, soundFile: `${name}.m4a` };
}

async function still(name, index, width = 1600, height = 900) {
  const [a, b] = PALETTES[(index + 3) % PALETTES.length];
  const sun = `drawbox=x=0:y=ih*0.72:w=iw:h=ih*0.28:color=black@0.35:t=fill`;
  const grid = `drawgrid=w=iw/6:h=ih/6:t=1:color=white@0.12`;
  const mark = `drawtext=text='${index + 1}':x=w*0.08:y=h*0.76:fontsize=h*0.14:fontcolor=white@0.85`;
  await ffmpeg(
    "-f", "lavfi", "-i", `gradients=s=${width}x${height}:d=1:c0=${a}:c1=${b}:n=2:seed=${index + 20}`,
    "-vf", `${sun},${grid},${mark}`, "-frames:v", 1, join(OUT, `${name}.png`),
  );
  return { file: `${name}.png`, media: "image", mime: "image/png", width, height };
}

/** Three scores in different keys. A steady root note makes a gap or a click easy to measure. */
async function score(name, root, seconds = 150) {
  const notes = [1, 1.25, 1.5, 2].map(
    (ratio, step) => `0.09*sin(2*PI*${root * ratio}*t)*(0.6+0.4*sin(2*PI*t/${4 + step}))`,
  );
  await ffmpeg("-f", "lavfi", "-i", `aevalsrc='${notes.join("+")}':s=48000:d=${seconds}`, "-c:a", "aac", "-b:a", "128k", join(OUT, `${name}.m4a`));
  return { file: `${name}.m4a`, media: "audio", mime: "audio/mp4", durationMs: seconds * 1000 };
}

async function tone(name, frequency, seconds) {
  await ffmpeg("-f", "lavfi", "-i", `sine=f=${frequency}:d=${seconds}:r=48000`, join(OUT, `${name}.wav`));
  return { file: `${name}.wav`, media: "audio", mime: "audio/wav", durationMs: seconds * 1000 };
}

const LINES = [
  ["Narrator", "Every great film begins with a single, slightly overcooked idea."],
  ["Director", "Give me the meatball. No. The other meatball."],
  ["Gaffer", "The light is behind you."],
  ["Director", "The light is always behind me."],
  ["Narrator", "Nobody spoke for eleven seconds."],
  ["Producer", "Is that in the budget?"],
  ["Gaffer", "It's a ladle."],
  ["Director", "Then it's in the budget."],
  ["Narrator", "They had three days, two noodles and one take."],
  ["Producer", "Roll it."],
];
const VOICES = { Narrator: "Daniel", Director: "Moira", Gaffer: "Fred", Producer: "Samantha" };

/** A scratch voice from macOS when there is one, or a hum of about the right length. */
async function voice(name, speaker, line, index) {
  const path = join(OUT, `${name}.wav`);
  try {
    const raw = join(OUT, `${name}.aiff`);
    await run("say", ["-v", VOICES[speaker], "-o", raw, line]);
    await ffmpeg("-i", raw, "-ar", 48000, "-ac", 1, path);
    await rm(raw);
  } catch {
    const seconds = Math.max(1, line.split(" ").length / 2.6);
    await ffmpeg("-f", "lavfi", "-i", `sine=f=${180 + index * 20}:d=${seconds}`, "-af", "tremolo=f=4", path);
  }
  const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]);
  return { file: `${name}.wav`, media: "audio", mime: "audio/wav", durationMs: Math.round(Number(stdout) * 1000), speaker, line };
}

const jobs = [
  ...Array.from({ length: 6 }, (_, i) => [`clip-${i}`, () => video(`clip-${i}`, { clip: i, seconds: 12, tone: 440 + i * 110 })]),
  ...Array.from({ length: 4 }, (_, i) => [`take-${i}`, () => video(`take-${i}`, { clip: 8 + i, seconds: 10, label: `take ${i + 1}`, tone: 520 + i * 90 })]),
  ["tall-0", () => video("tall-0", { clip: 12, seconds: 8, width: 720, height: 1280 })],
  ["long", () => video("long", { clip: 15, seconds: 120, label: "imported film" })],
  ["beeps", () => prepared("beeps", 140)],
  ...Array.from({ length: 6 }, (_, i) => [`still-${i}`, () => still(`still-${i}`, i)]),
  ["score-low", () => score("score-low", 110)],
  ["score-mid", () => score("score-mid", 146.83)],
  ["score-high", () => score("score-high", 196)],
  ["tone-330", () => tone("tone-330", 330, 20)],
  ["tone-550", () => tone("tone-550", 550, 20)],
  ...LINES.map(([speaker, line], i) => [`voice-${i}`, () => voice(`voice-${i}`, speaker, line, i)]),
];

const assets = {};
const queue = [...jobs];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      const [name, make] = job;
      const facts = await make();
      const bytes = await readFile(join(OUT, facts.file));
      assets[name] = { ...facts, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
      console.log(name);
    }
  }),
);
await writeFile(manifestPath, JSON.stringify({ version: VERSION, fps: FPS, assets }, null, 2));
console.log(`Made ${jobs.length} files in ${OUT}`);
