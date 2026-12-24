#!/usr/bin/env node
// Fills a throwaway studio with pictures and a few more projects, so the app can be judged full.
//
//   mise run dev                       in one terminal
//   npm run demo -- http://127.0.0.1:5173
//
// It only talks to loopback. It is not for the real studio.
import { randomUUID } from "node:crypto";
import { addSheets } from "./characters.mjs";
import { addCutFilm } from "./cut.mjs";
import { FRAMES, frameSvg } from "./frames.mjs";
import { fillLibrary } from "./library.mjs";
import { connect } from "./studio.mjs";

const base = process.argv[2] ?? "http://127.0.0.1:5173";

const BOARDS = {
  "The Last Fork": [
    "alps", "scrapbook", "boardroom", "tarmac", "console", "alarm", "phones", "tree",
    "bedroom", "phones", "scrapbook", "tree", "alps", "console", "phones",
  ],
  "Nine O’Clock Noodles": ["bedroom", "console", "phones", "tree", "bedroom", "phones"],
};

const { call, change, upload } = connect(base);

const frames = {};
for (const name of Object.keys(FRAMES)) {
  frames[name] = await upload(new TextEncoder().encode(frameSvg(name)), { name: `${name}.svg`, mime: "image/svg+xml" });
}

const { entities } = await call("/api/sync?scope=studio");
const projects = entities.filter((entity) => entity.kind === "project");

const idea = (data) => ({
  op: "create",
  kind: "project",
  id: randomUUID(),
  projectId: null,
  data: { type: "commercial", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false, ...data },
});
if (!projects.some(({ data }) => data.title === "The long boil")) {
  for (const data of [
    { title: "Al dente", type: "meme", aspect: "1:1", idea: "A timer that judges you" },
    { title: "New mom, one free hand", stage: "writing", idea: "She only has the baby’s nap to call a friend back. The nap has other plans." },
    { title: "The long boil", type: "presentation", stage: "writing", idea: "A talk about shipping slowly, told as a recipe" },
  ]) {
    await change(`Capture ${data.title}`, [idea(data)]);
  }
}

for (const [title, names] of Object.entries(BOARDS).reverse()) {
  const project = projects.find(({ data }) => data.title.replace("'", "’") === title);
  if (!project) continue;
  const board = await call(`/api/sync?scope=project&project=${project.id}`);
  const scenes = board.entities.filter(({ kind }) => kind === "scene").sort((a, b) => (a.data.order < b.data.order ? -1 : 1));
  await change("Add frames", [
    { op: "patch", id: project.id, baseRev: project.rev, patch: { coverAssetId: frames[names[0]], stage: title === "The Last Fork" ? "board" : "cut" } },
    ...scenes.map((scene, index) => ({
      op: "patch",
      id: scene.id,
      baseRev: scene.rev,
      patch: { frameAssetId: frames[names[index % names.length]], status: index < 3 ? "approved" : index % 5 === 4 ? "revise" : "open" },
    })),
  ]);
  if (board.entities.some(({ kind }) => kind === "note" || kind === "shot")) continue;
  if (title === "The Last Fork") {
    await addNotes(project, scenes);
    await addCuts(project, scenes, names);
  } else await addTakes(project, scenes[4]);
}

async function addNotes(project, scenes) {
  for (const [index, body, reply] of [
    [2, "Hold on the faces two beats longer.", "Held for 18 more frames before the pen drops."],
    [3, "The rolls are in the wrong basket.", "Swapped the baskets on the airfield."],
  ]) {
    const id = randomUUID();
    const data = { body, state: "queued", target: { sceneId: scenes[index].id, start: 0 }, source: "owner" };
    let { entities: [note] } = await change("Leave a note", [{ op: "create", kind: "note", id, projectId: project.id, data }]);
    for (const patch of [{ state: "sent" }, { state: "working" }, { state: "done", reply }]) {
      ({ entities: [note] } = await change("Work on a note", [{ op: "patch", id, baseRev: note.rev, patch }]));
    }
  }
}

/** Two cuts made of the stills, so they can be watched and held up against each other. Two scenes differ. */
async function addCuts(project, scenes, names) {
  const lengthOf = ({ data }) => (data.source ? data.source.end - data.source.start : 72);
  const sections = scenes.map((scene, index) => ({
    id: `s${index}`, type: "still", sceneId: scene.id, assetId: frames[names[index]], frames: lengthOf(scene),
  }));
  const { entities: all } = await call(`/api/sync?scope=project&project=${project.id}`);
  const old = all.find(({ kind }) => kind === "cut");
  const ready = { status: "ready", renderAssetId: frames[names[0]] };
  const newer = sections.map((one, index) => {
    if (index === 5) return { ...one, frames: one.frames + 36 };
    return index === 9 ? { ...one, assetId: frames.tarmac } : one;
  });
  await change("Add cuts", [
    { op: "patch", id: old.id, baseRev: old.rev, patch: { sections, ...ready } },
    {
      op: "create", kind: "cut", id: randomUUID(), projectId: project.id,
      data: { ...old.data, name: "Cut 09", number: 9, parentId: old.id, sections: newer, ...ready },
    },
  ]);
}

async function addTakes(project, scene) {
  const shotId = randomUUID();
  const prompt = "A smile, and then the thumb presses play.";
  const shot = {
    sceneId: scene.id, order: "a0", beatIds: [], title: "Reading it in bed", camera: "Close, handheld", prompt,
    characterIds: [], params: {}, frames: 64,
  };
  const recipe = { provider: "demo", model: "drawing", prompt, params: {}, referenceAssetIds: [] };
  await change("Add takes", [
    { op: "create", kind: "shot", id: shotId, projectId: project.id, data: shot },
    ...["bedroom", "phones", "console"].map((name, index) => ({
      op: "create",
      kind: "take",
      id: randomUUID(),
      projectId: project.id,
      data: { shotId, number: index + 1, assetId: frames[name], recipe, status: "ready" },
    })),
  ]);
}

await fillLibrary(connect(base), frames);
await addCutFilm(connect(base));
await addSheets(connect(base));

console.log(`The demo is on ${base}`);
