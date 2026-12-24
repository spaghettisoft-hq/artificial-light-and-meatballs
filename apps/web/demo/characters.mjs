// Invented characters for the demo.
import { randomUUID } from "node:crypto";
import { face, figure, hands, THINGS } from "./figures.mjs";

const CREW = { type: "agent", name: "The writers" };
const POSE = [-40, 40, 680, 1130];
const REACH = [0, 40, 780, 1130];

/** Fills the cast. Everybody is drawn here, so nobody's likeness and nobody's money is in it. */
export async function addSheets({ change, upload, studio }) {
  if ((await studio()).some(({ kind, data }) => kind === "character" && data.name === "Margo Flint")) return;
  const art = await drawCast(async (drawing, name) => {
    const id = await upload(new TextEncoder().encode(drawing), { name: `${name}.svg`, mime: "image/svg+xml" });
    const [, width, height] = /width="(\d+)" height="(\d+)"/.exec(drawing);
    await change("Measure a picture", [{ op: "patch", id, baseRev: 1, patch: { width: Number(width), height: Number(height) } }]);
    return id;
  });
  const things = props(art).map((data) => ({ op: "create", kind: "set", id: randomUUID(), projectId: null, data }));
  await change("Add props", things);
  for (const data of cast(art, things.map(({ id }) => id))) await change(`Cast ${data.name}`, [{ op: "create", kind: "character", id: randomUUID(), projectId: null, data }]);
}

/** Draws and stores everything, and says which file is which. `store` takes a drawing and a name and returns an ID. */
async function drawCast(store) {
  const all = {};
  const add = async (key, name, drawing) => {
    all[key] = await store(drawing, name);
  };
  for (const [index, view] of ["front", "threeQuarter", "side", "back"].entries()) {
    const turn = [0, 0.5, 1, 2][index];
    await add(`margo.${view}`, `Margo ${view}`, figure("margo", { turn }));
    await add(`crumb.${view}`, `Crumb ${view}`, figure("crumb", { turn, view: [0, 40, 600, 1130] }));
    if (view !== "side") await add(`wedding.${view}`, `Margo wedding ${view}`, figure("margo", { turn, outfit: "wedding" }));
  }
  await add("jumper.front", "Margo jumper front", figure("margo", { outfit: "jumper", mood: "happy" }));
  await add("margo.front2", "Margo front, tired", figure("margo", { mood: "sad" }));
  await add("margo.front3", "Margo front, smiling", figure("margo", { mood: "happy" }));
  for (const mood of ["neutral", "happy", "sad", "angry", "surprised", "afraid", "sly"]) await add(`margo.${mood}`, `Margo ${mood}`, face("margo", mood));
  await add("margo.points", "Margo points", figure("margo", { pose: "points", view: REACH }));
  await add("margo.climbs", "Margo climbs", figure("margo", { pose: "climbs", view: POSE }));
  await add("margo.shrugs", "Margo shrugs", figure("margo", { pose: "shrugs", mood: "sly", view: POSE }));
  await add("margo.laughs", "Margo laughs", figure("margo", { pose: "laughs", mood: "happy", view: POSE }));
  await add("margo.mug", "Margo hands mug", hands("margo", "mug"));
  await add("margo.matches", "Margo hands match", hands("margo", "matches"));
  await add("margo.take", "Margo, a take", figure("margo", { turn: 0.5, mood: "surprised", paper: "dusk", view: [-220, 20, 1040, 585] }));
  await add("margo.take2", "Margo, another take", figure("margo", { mood: "sly", paper: "lamp", view: [-220, 20, 1040, 585] }));
  await add("crumb.side2", "Crumb side, cross", figure("crumb", { turn: 1, mood: "angry", view: [0, 40, 600, 1130] }));
  await add("crumb.neutral", "Crumb neutral", face("crumb", "neutral"));
  await add("crumb.happy", "Crumb laughing", face("crumb", "happy"));
  await add("crumb.angry", "Crumb angry", figure("crumb", { mood: "angry", paper: "dusk", view: [-220, 20, 1040, 585] }));
  await add("crumb.quarter", "Crumb three quarter", figure("crumb", { turn: 0.5, paper: "sea", view: [-220, 20, 1040, 585] }));
  await add("crumb.wide", "Crumb on the quay", figure("crumb", { mood: "surprised", paper: "lamp", view: [-420, 20, 1440, 810] }));
  await add("crumb.sea", "Crumb and the sea", figure("crumb", { mood: "happy", paper: "sea", view: [-320, 20, 1240, 700] }));
  await add("lantern", "Lantern", THINGS.lantern);
  await add("flask", "Flask", THINGS.flask);
  return all;
}

const place = (where, assetId, more = {}) => ({ id: randomUUID(), place: where, candidateIds: [], ...(assetId && { assetId }), ...more });
const base = { description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" };
const note = (text) => ({ id: randomUUID(), text, author: { type: "owner", name: "Director" }, at: "2026-12-22T09:00:00Z" });

/** What Margo carries. */
const props = (art) => [
  { name: "Her father’s lantern", category: "prop", description: "Brass, dented on one side", notes: "", referenceAssetIds: [art.lantern] },
  { name: "The flask", category: "prop", description: "Soup. Never tea", notes: "", referenceAssetIds: [art.flask] },
];

/** A full sheet, half of one, one with only a name, and one from before there were sheets. */
function cast(art, propIds) {
  const [raincoat, jumper, wedding] = [randomUUID(), randomUUID(), randomUUID()];
  const full = {
    ...base,
    name: "Margo Flint",
    description: "Keeps a lighthouse that has been automatic since 1987",
    notes: [note("Boots stay on, indoors too"), note("Never looks at the camera"), note("Bob cut just below the ears, no fringe over the eyes")],
    mannerisms: "Climbs as if every stair is a colleague. Points with the whole arm. Holds a mug with both hands and never drinks from it.",
    referenceAssetIds: [art["margo.neutral"]],
    voice: { engine: "scratch", voiceId: "bf_emma", speed: 1 },
    outfits: [
      { id: raincoat, name: "The yellow raincoat", words: "Buttoned to the knee, hood down, red boots." },
      { id: jumper, name: "Night off", words: "Striped jumper and wool socks. Only seen after ten." },
      { id: wedding, name: "Her sister’s wedding", words: "Green dress. She kept the boots." },
    ],
    usualOutfitId: raincoat,
    sheet: [
      place("front", art["margo.front"], { candidateIds: [art["margo.front2"], art["margo.front3"]] }),
      place("threeQuarter", art["margo.threeQuarter"]),
      place("side", art["margo.side"]),
      place("back", art["margo.back"]),
      ...["neutral", "happy", "sad", "angry", "surprised", "afraid"].map((feeling) => place("face", art[`margo.${feeling}`], { feeling })),
      place("face", art["margo.sly"], { label: "Caught lying" }),
      place("pose", art["margo.climbs"], { label: "Climbing" }),
      place("pose", art["margo.points"], { label: "A ship, probably" }),
      place("pose", art["margo.shrugs"], { label: "Not her fault" }),
      place("pose", art["margo.laughs"], { label: "Laughing" }),
      place("hands", art["margo.mug"], { label: "The mug" }),
      place("hands", art["margo.matches"], { label: "Lighting it by hand" }),
      place("front", art["jumper.front"], { outfitId: jumper }),
      place("front", art["wedding.front"], { outfitId: wedding }),
      place("threeQuarter", art["wedding.threeQuarter"], { outfitId: wedding }),
      place("back", art["wedding.back"], { outfitId: wedding }),
    ],
    propIds,
    colors: [
      { name: "Skin", hex: "#e7ae86" },
      { name: "Hair", hex: "#3b2a2a" },
      { name: "Raincoat", hex: "#e9b52f" },
      { name: "Trousers", hex: "#33475a" },
      { name: "Boots", hex: "#a8372c" },
    ],
    heightCm: 168,
    backstory: "Third Flint to keep the light. The coast guard switched it to automatic when she was eleven and nobody told her father. She found the letter after he died, put it back in the drawer, and went up to light the lamp.",
    wants: "One ship to need her.",
    mood: "Dry. Busy. Alarmed by visitors.",
    relations: "Captain Crumb owes her forty pounds. She has not mentioned it, daily.",
    speechStyle: "Short sentences, said while doing something else. Facts first, feelings never, unless you count the weather.",
    catchphrases: ["It’s automatic. So am I.", "Mind the third step.", "That’s not fog."],
    neverSays: ["lonely", "beautiful", "sorry"],
    sayAs: [{ word: "Skerryvore", as: "skerry-VORE" }, { word: "Flint", as: "one beat, hard T" }],
    productionVoice: { provider: "higgsfield", voiceId: "731b4ffe-e95e-59f4-8c00-81608936091f", model: "text2speech_v2", params: { variant: "elevenlabs", voice_type: "preset" }, direction: "Tired, amused, close to the microphone. She is telling you, not performing." },
    recipes: [
      {
        id: randomUUID(), provider: "higgsfield", model: "Seedance 2.5",
        words: "Woman in her forties, dark bob just below the ears, buttoned yellow raincoat to the knee, red rubber boots. Storybook 3D, soft key light from the left.",
        params: { resolution: "1080p", seconds: 5, motion: "low" }, referenceAssetIds: [art["margo.front"], art["margo.threeQuarter"], art["margo.neutral"]], proofAssetId: art["margo.take"],
      },
      {
        id: randomUUID(), provider: "higgsfield", model: "Nano Banana Pro",
        words: "Same woman as the picture. Keep the hair length and the boots. Change only the room.",
        params: { aspect: "16:9", quality: "2k" }, referenceAssetIds: [art["margo.front"]], proofAssetId: art["margo.take2"],
      },
    ],
  };
  const half = {
    ...base,
    name: "Captain Crumb",
    description: "A ferry captain who is afraid of the open sea",
    notes: [note("The cap never comes off")],
    wardrobe: "Navy jumper, too long",
    referenceAssetIds: [art["crumb.neutral"], art["crumb.angry"], art["crumb.quarter"], art["crumb.wide"]],
    voice: { engine: "scratch", voiceId: "bm_lewis", speed: 1 },
    sheet: [
      place("front", art["crumb.front"]),
      place("side", null, { candidateIds: [art["crumb.side"], art["crumb.side2"]] }),
      place("face", art["crumb.neutral"], { feeling: "neutral" }),
      place("face", art["crumb.happy"], { feeling: "happy" }),
    ],
    speechStyle: "Loud, and then suddenly not.",
    proposals: [{ id: randomUUID(), field: "backstory", text: "Ran the same eleven-minute crossing for thirty years and has a medal for it. He has never been past the harbour wall.", author: CREW }],
  };
  const { sheet: _, speechStyle: _style, proposals: _proposals, ...old } = half;
  const before = { ...old, name: "Old Crumb", referenceAssetIds: [art["crumb.sea"], art["crumb.neutral"], art["crumb.angry"], art["crumb.quarter"], art["crumb.wide"], art["crumb.front"], art["crumb.side"]] };
  return [full, half, { ...base, name: "Tuck" }, before];
}
