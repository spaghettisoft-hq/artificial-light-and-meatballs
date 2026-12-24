// The demo's shelf: a cast, some sets, a brand kit, songs and clips. All drawn or computed.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOGOS, PLACES, portrait, tune } from "./drawings.mjs";

const SCALE = [220, 247, 277, 330, 370, 440, 494, 554];
const walk = (seed, length) => Array.from({ length }, (_, n) => SCALE[(n * seed + ((n * n) % 5)) % SCALE.length]);

const SONGS = [
  ["Water’s on", 3, 40, "cleared", "Written for the demo by a for loop."],
  ["The colander", 5, 64, "temp", "Stand-in until the real band answers."],
  ["Overture for one fork", 7, 90, "unknown", undefined],
  ["Simmer", 2, 120, "unknown", undefined],
];

/** FFmpeg's own test pictures. Without FFmpeg the shelf just has no clips. */
const CLIPS = [
  ["Zoom into the sauce", "mandelbrot=size=1280x720:rate=24", 6],
  ["Cells at breakfast", "life=size=320x180:rate=24:mold=10:ratio=0.1:death_color=#c0422c:life_color=#f2c14e,scale=1280:720:flags=neighbor", 5],
  ["Slow gradient", "gradients=size=1280x720:rate=24:c0=#7a2217:c1=#f2c14e:c2=#1f3a3d:n=3:speed=0.02", 4],
  ["Vertical test", "testsrc2=size=720x1280:rate=24", 3],
];

function drawClip(source, seconds) {
  const folder = mkdtempSync(join(tmpdir(), "alm-demo-"));
  const file = join(folder, "clip.mp4");
  try {
    const picture = ["-f", "lavfi", "-t", String(seconds), "-i", source, "-f", "lavfi", "-t", String(seconds), "-i", "sine=frequency=330"];
    execFileSync("ffmpeg", ["-loglevel", "error", ...picture, "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-shortest", file]);
    return new Uint8Array(readFileSync(file));
  } catch {
    return null;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

const note = (text) => ({ id: randomUUID(), text, author: { type: "owner", name: "Director" }, at: new Date().toISOString() });

/** The studio cannot measure a drawing, so this says how big each one is. */
async function measureDrawings({ change, studio }) {
  const drawings = (await studio()).filter(({ kind, data }) => kind === "asset" && data.mime === "image/svg+xml" && !data.width);
  const sizeOf = ({ name }) => (name.startsWith("Al Dente") ? { width: 500, height: 300 } : { width: 1600, height: 900 });
  if (drawings.length > 0) await change("Measure drawings", drawings.map(({ id, rev, data }) => ({ op: "patch", id, baseRev: rev, patch: sizeOf(data) })));
}

export async function fillLibrary({ change, upload, studio }, frames) {
  const before = await studio();
  if (before.some(({ kind, data }) => kind === "character" && data.name === "Nonna Pina")) return;
  const film = before.find(({ kind, data }) => kind === "project" && data.title === "The Last Fork");
  const wav = { mime: "audio/wav" };

  for (const [name, seed, length, rights] of SONGS) await upload(tune(walk(seed, length)), { name: `${name}.wav`, rights, ...wav });
  for (const [name, source, seconds] of CLIPS) {
    const clip = drawClip(source, seconds);
    if (clip) await upload(clip, { name: `${name}.mp4`, mime: "video/mp4", ...(film && { projectId: film.id }) });
  }
  await upload(new TextEncoder().encode("NONNA\nIt is not ready.\n\nCOURIER\nThe app says it is ready.\n\nNONNA\nThe app has never met my sauce.\n"), {
    name: "Kitchen scene.txt",
    mime: "text/plain",
  });
  const over = await upload(tune([660, 880, 0, 440], { beat: 0.16, bright: 4 }), { name: "Fork on glass.wav", rights: "cleared", ...wav });
  const hello = await upload(tune([196, 220, 247, 220, 196, 175, 196, 0], { beat: 0.22, bright: 6 }), { name: "Nonna says hello.wav", ...wav });

  const face = async (name, mood, turn) => upload(portrait(name, mood, turn), { name: `${name}, ${mood}.svg`, mime: "image/svg+xml" });
  const cast = [
    ["Nonna Pina", "nonna", "A tiny grandmother with total authority over one kitchen.", ["Reading glasses always on, never on a chain", "Hair in a bun, even in bed"], "Burgundy cardigan, apron", "Taps the spoon twice before she speaks", "fictional", [hello]],
    ["Marco", "chef", "Runs the pass. Has not sat down since 2009.", ["Moustache is full and level"], "Chef’s whites", "", "fictional", []],
    ["The Host", "host", "Reads terrible news beautifully.", [], "Blue jacket", "Holds the smile one second too long", "parodyPending", []],
    ["Dario", "courier", "", [], "", "", "consented", []],
  ];
  for (const [name, who, description, notes, wardrobe, mannerisms, likeness, sounds] of cast) {
    const pictures = [await face(who, "calm", 0), await face(who, "shout", 90), await face(who, "worried", -120)];
    const data = { name, description, notes: notes.map(note), wardrobe, mannerisms, likeness, referenceAssetIds: [...pictures, ...sounds] };
    await change(`Add ${name}`, [{ op: "create", kind: "character", id: randomUUID(), projectId: null, data }]);
  }

  const places = {};
  for (const [name, bytes] of Object.entries(PLACES)) places[name] = await upload(bytes, { name: `${name}.svg`, mime: "image/svg+xml", rights: "cleared" });
  const sets = [
    ["Nonna’s kitchen", "location", "One window, morning light, steam.", "The red pot is always on the stove.", [places.kitchen, frames.bedroom]],
    ["News booth", "location", "A desk that has seen things.", "", [places.booth]],
    ["The timer", "prop", "Red, mechanical, judgmental.", "It never shows the right time.", [places.timer]],
    ["Order screen", "screen", "The delivery app, one button.", "", [places.phone]],
  ];
  for (const [name, category, description, notes, referenceAssetIds] of sets) {
    const data = { name, category, description, notes, referenceAssetIds };
    await change(`Add ${name}`, [{ op: "create", kind: "set", id: randomUUID(), projectId: null, data }]);
  }

  const logoAssetIds = [];
  for (const [name, bytes] of Object.entries(LOGOS)) logoAssetIds.push(await upload(bytes, { name: `${name}.svg`, mime: "image/svg+xml", rights: "cleared" }));
  const brandId = randomUUID();
  const brand = {
    name: "Al Dente",
    version: 1,
    logoAssetIds,
    colors: [
      { name: "Sauce", hex: "#7a2217" },
      { name: "Pomodoro", hex: "#c0422c" },
      { name: "Crust", hex: "#e0862b" },
      { name: "Durum", hex: "#f2c14e" },
      { name: "Flour", hex: "#fbf6ea" },
    ],
    fonts: ["Bebas Neue", "Hubot Sans", "Sugo Display"],
    voice: "A grandmother who has read the contract. Warm, brief, and never wrong about pasta.",
    claims: ["Eleven minutes, start to finish", "Made in one pot"],
    bannedWords: ["artisanal", "journey", "foodie"],
    endCards: ["It’s ready when it’s ready."],
    sonicAssetIds: [over],
  };
  await change("Add Al Dente", [{ op: "create", kind: "brand", id: brandId, projectId: null, data: brand }]);
  const pinned = (await studio()).find(({ id }) => id === film?.id);
  if (pinned) await change("Use Al Dente", [{ op: "patch", id: pinned.id, baseRev: pinned.rev, patch: { brandId } }]);
  await measureDrawings({ change, studio });
}
