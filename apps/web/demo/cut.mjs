// A two minute film that is ready to cut: lines with voices, drawn frames, a shot with three takes, and
// three scores, of which one may be used. Nothing in it is real.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { PLACES, portrait, tune } from "./drawings.mjs";
import { frameSvg } from "./frames.mjs";

const TITLE = "Eleven Minutes";
const FPS = 24;

/** Scene title, frame, then each line: speaker, words and the pause before it in frames. */
const SCENES = [
  ["The kitchen", "kitchen", ["NONNA", "Every evening, at the same time, somebody asks me the same question.", 36], ["NONNA", "Is it ready?", 12]],
  ["The question", "nonna", ["NONNA", "It is not ready.", 18], ["NONNA", "It is ready when it is ready.", 8]],
  ["The app", "phone", ["THE APP", "Your order is ready.", 14], ["NONNA", "The app has never met my sauce.", 20]],
  ["Marco", "chef", ["MARCO", "Nonna, there are eleven people at the door.", 6], ["NONNA", "Then there are eleven minutes.", 16]],
  ["Dario", "courier", ["DARIO", "I can wait.", 30], ["DARIO", "I cannot wait.", 40]],
  ["The timer", "timer", ["On screen", "Eleven minutes to go", 0], ["NONNA", "Nobody touches the timer.", 12]],
  ["The pour", "take", ["", "", 0]],
  ["The host", "booth", ["THE HOST", "We go live to a kitchen where, for nine minutes now, nothing has happened.", 10], ["THE HOST", "Experts call it cooking.", 14]],
  ["Marco again", "chef", ["MARCO", "Nonna. Please.", 8], ["NONNA", "Six minutes.", 26]],
  ["The window", "bedroom", ["DARIO", "I have started to understand pasta.", 20], ["DARIO", "I have started to understand my father.", 18]],
  ["The spoon", "nonna", ["NONNA", "Now.", 48], ["MARCO", "Now?", 6], ["NONNA", "No.", 36]],
  ["The table", "kitchen", ["MARCO", "How did you know?", 12], ["NONNA", "I set a timer. I am not a wizard.", 22]],
  ["The end", "end", ["On screen", "Al Dente", 0], ["NONNA", "It is ready.", 24]],
];

const SCORES = [["Slow boil", 3, 130, "cleared"], ["Rolling boil", 5, 130, "temp"], ["Boiled over", 7, 130, "unknown"]];
const SCALE = [147, 165, 185, 220, 247, 294, 330, 370];

function drawTake(folder, index) {
  const file = join(folder, `take-${index}.mp4`);
  const pictures = ["mandelbrot=size=1280x720:rate=24", "life=size=320x180:rate=24:mold=10:ratio=0.1:death_color=#c0422c:life_color=#f2c14e,scale=1280:720:flags=neighbor", "gradients=size=1280x720:rate=24:c0=#7a2217:c1=#f2c14e:c2=#1f3a3d:n=3:speed=0.02"];
  const input = ["-f", "lavfi", "-t", "10", "-i", pictures[index], "-f", "lavfi", "-t", "10", "-i", `sine=frequency=${180 + index * 40}`];
  execFileSync("ffmpeg", ["-loglevel", "error", ...input, "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", "-shortest", file]);
  return new Uint8Array(readFileSync(file));
}

/** The renderer takes photographs and not drawings, so each drawing has its picture taken. */
async function photograph(drawings) {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
    const taken = {};
    for (const [name, svg] of Object.entries(drawings)) {
      await page.setContent(`<style>body{margin:0}svg{display:block;width:1600px;height:900px}</style>${typeof svg === "string" ? svg : new TextDecoder().decode(svg)}`);
      taken[name] = new Uint8Array(await page.screenshot());
    }
    return taken;
  } finally {
    await browser.close();
  }
}

/** A voice made of notes, about as long as the words take to say. */
const speak = (words, seed) => {
  const syllables = Math.max(2, Math.round(words.split(" ").length * 1.7));
  return tune(Array.from({ length: syllables }, (_, n) => SCALE[(n * seed + n * n) % SCALE.length]), { beat: 0.42, bright: 5 });
};

export async function addCutFilm({ change, upload, studio }) {
  const before = await studio();
  if (before.some(({ kind, data }) => kind === "project" && data.title === TITLE)) return;
  const brand = before.find(({ kind, data }) => kind === "brand" && data.name === "Al Dente");
  const people = Object.fromEntries(["nonna", "chef", "courier"].map((who) => [who, portrait(who, "calm", 20)]));
  const pictures = {};
  for (const [name, bytes] of Object.entries(await photograph({ ...PLACES, ...people, bedroom: frameSvg("bedroom") }))) {
    pictures[name] = await upload(bytes, { name: `${name}, on the day.png`, mime: "image/png", rights: "cleared" });
  }

  const projectId = randomUUID();
  const film = { type: "commercial", title: TITLE, idea: "Everybody waits for the same pot.", stage: "board", workspace: "studio", fps: FPS, aspect: "16:9", archived: false, coverAssetId: pictures.kitchen };
  await change("Add a film to cut", [{ op: "create", kind: "project", id: projectId, projectId: null, data: { ...film, ...(brand && { brandId: brand.id }) } }]);

  const own = { projectId, rights: "cleared" };
  const ops = [];
  const add = (kind, data, id = randomUUID()) => {
    ops.push({ op: "create", kind, id, projectId, data });
    return id;
  };
  for (const [index, [title, picture, ...lines]] of SCENES.entries()) {
    const frame = pictures[picture];
    const sceneId = add("scene", { order: `a${index.toString(36)}`, title, status: "open", action: "", sound: "", ...(frame && { frameAssetId: frame }) });
    const beatIds = [];
    for (const [at, [speaker, line, gapFrames]] of lines.entries()) {
      const isSpoken = line && speaker !== "On screen";
      const voice = isSpoken ? await upload(speak(line, index + at + 2), { name: `${line}.wav`, mime: "audio/wav", ...own }) : undefined;
      const advance = line ? { type: "auto" } : { type: "frames", frames: 168 };
      beatIds.push(add("beat", { sceneId, order: `a${at}`, line, action: line ? "" : "The sauce goes in. All of it.", advance, gapFrames, alternates: [], ...(speaker && { speaker }), ...(voice && { voiceAssetId: voice }) }));
    }
    if (picture === "take") await addShot(sceneId, beatIds);
  }

  async function addShot(sceneId, beatIds) {
    const shotId = randomUUID();
    const takeIds = [randomUUID(), randomUUID(), randomUUID()];
    const folder = mkdtempSync(join(tmpdir(), "alm-demo-"));
    const prompt = "Sauce, falling, as if it had somewhere to be.";
    const recipe = { provider: "demo", model: "arithmetic", prompt, params: {}, referenceAssetIds: [] };
    try {
      add("shot", { sceneId, order: "a0", beatIds, title: "The pour", camera: "Overhead", prompt, characterIds: [], params: {}, frames: 168, pickedTakeId: takeIds[0] }, shotId);
      for (const [index, id] of takeIds.entries()) {
        const assetId = await upload(drawTake(folder, index), { name: `The pour, take ${index + 1}.mp4`, mime: "video/mp4", ...own });
        add("take", { shotId, number: index + 1, assetId, recipe, status: index === 0 ? "picked" : "ready" }, id);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }

  const scores = [];
  for (const [name, seed, seconds, rights] of SCORES) {
    const notes = Array.from({ length: seconds * 3 }, (_, n) => (n % 8 === 7 ? 0 : SCALE[(n * seed) % SCALE.length] / 2));
    const assetId = await upload(tune(notes, { beat: 1 / 3, bright: 3 }), { name: `${name}.wav`, mime: "audio/wav", rights });
    scores.push({ id: randomUUID(), name, assetId, rights });
  }
  // The shell of a cut holds the scores until there is a real one.
  const cutId = add("cut", {
    name: "Scores", number: 0, status: "draft", sections: [], format: { width: 1920, height: 1080, fps: FPS }, basis: {},
    mix: { tracks: [], scores, activeScoreId: scores[1].id, duckDb: -14, targetLufs: -14 },
  });
  await change("Write the film to cut", ops);
  const project = (await studio()).find(({ id }) => id === projectId);
  await change("Choose the scores", [{ op: "patch", id: projectId, baseRev: project.rev, patch: { mainCutId: cutId } }]);
}
