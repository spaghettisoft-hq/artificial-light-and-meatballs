import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ffmpeg } from "../../../engines/tool.ts";
import { chainOf, stillOf } from "../../web/src/production/chain.ts";
import { freeDrawings } from "../../web/src/production/drawing.ts";
import { type DataOf, type EntityOf, newId, previsMark, type PrevisSpec } from "../../web/src/protocol/index.ts";
import type { fakeAgents } from "./fake-agents.ts";
import { Reading } from "../src/reading.ts";
import { Snapshot } from "../src/snapshot.ts";
import type { openStudio } from "./studio.ts";

type Studio = Awaited<ReturnType<typeof openStudio>>;
type Agents = Awaited<ReturnType<typeof fakeAgents>>;

export const ROOM: PrevisSpec = {
  version: 1,
  shot: { width: 640, height: 360, fps: 24, frames: 96, framing: { size: "WS", lens: 35, move: "static" } },
  room: { width: 6, depth: 5, height: 2.7, wainscot: { height: 0.9 }, openings: [{ type: "window", wall: "left", at: 0, width: 1.4, height: 1.2, sill: 1 }] },
  assets: [{ id: "hero", name: "Karen", source: { type: "mannequin" }, position: [0, 0, 0] }],
};

/** A picture that no other test has. The same bytes would be the same file. */
export async function paint(path: string, source = "testsrc2=s=1280x720", filter = ""): Promise<string> {
  const hue = `hue=h=${randomInt(360)}:s=${1 + randomInt(1000) / 1000}`;
  await ffmpeg(["-f", "lavfi", "-i", source, "-vf", [hue, filter].filter(Boolean).join(","), "-frames:v", "1", path]);
  return path;
}

/** A film with one kitchen in two scenes, both filmed in 3D: Karen alone, and then Bob, who has two lines. */
export async function kitchen({ at, create, upload, http, ask }: Studio, film: string, workspace: "studio" | "private" = "studio") {
  const inFilm = { projectId: film, workspace };
  const keyframe = async (): Promise<string> => upload(await paint(at(`${newId()}.png`), "testsrc=s=640x360"), { ...inFilm, mime: "image/png", origin: "render" });
  const place = await create("set", { name: "The kitchen", category: "location", description: "Green walls with white panels", notes: "", referenceAssetIds: [] }, newId(), film);
  const person = (name: string, more: Partial<DataOf<"character">> = {}) => create("character", { name, description: `${name} the puppet`, notes: [], wardrobe: "a green sweater", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...more }, newId(), film);
  const face = await upload(await paint(at(`${newId()}.png`)), { ...inFilm, mime: "image/png", origin: "upload" });
  const karen = await person("Karen", { sheet: [{ id: "f", place: "front", assetId: face, candidateIds: [] }] });
  const bob = await person("Bob");
  const scene = async (order: string, title: string, who: EntityOf<"character">, lines: string[]) => {
    const frames = lines.map((_, index) => index * 48);
    const keyframes: string[] = [];
    for (const _ of lines) keyframes.push(await keyframe());
    const previs: DataOf<"scene">["previs"] = { mode: "keyframe", spec: ROOM, assetId: keyframes[0]!, keyframeAssetIds: keyframes, keyframeFrames: frames, diagnostics: [], mark: previsMark(ROOM) };
    const made = await create("scene", { order, title, status: "open", action: `${who.data.name} cooks.`, sound: "", setId: place.id, previs }, newId(), film);
    const shots: EntityOf<"shot">[] = [];
    for (const [index, line] of lines.entries()) {
      const beat = await create("beat", { sceneId: made.id, order: `a${index}`, speaker: who.data.name, line, action: "", advance: { type: "frames", frames: 48 }, gapFrames: 0, alternates: [] }, newId(), film);
      shots.push(await create("shot", { sceneId: made.id, order: `a${index}`, beatIds: [beat.id], title: "", camera: "", prompt: "", characterIds: [who.id], params: {}, frames: 48 }, newId(), film));
    }
    return { scene: made, shots, keyframes };
  };
  const first = await scene("a0", "Breakfast", karen, ["Is that my pot?"]);
  const second = await scene("a1", "Lunch", bob, ["It was.", "Now it is soup."]);
  const now = async (): Promise<Reading> => new Reading((await Snapshot.read(http, film)).all);
  const shots = [...first.shots, ...second.shots];
  const shotNow = (reading: Reading, { id }: EntityOf<"shot">): EntityOf<"shot"> => reading.get("shot", id) ?? assert.fail("The shot is gone.");

  /** Asks for these stills as the page does, all at the same moment, and says how each job ended. */
  async function draw(asked: readonly EntityOf<"shot">[]) {
    const reading = await now();
    const drawings = freeDrawings(reading, film, asked.map((shot) => shotNow(reading, shot)), asked.map(() => newId()));
    const jobs: Awaited<ReturnType<typeof ask>>[] = [];
    for (const drawing of drawings) jobs.push(await ask("draw", drawing, { project: film }));
    return { drawings, ended: () => Promise.all(jobs.map((job) => job.ended())) };
  }
  const stills = async () => {
    const reading = await now();
    return shots.map((shot) => stillOf(reading, shotNow(reading, shot)));
  };
  return { film, place, karen, bob, face, first, second, shots, now, shotNow, draw, stills, setOf: (reading: Reading, shot: EntityOf<"shot">) => chainOf(reading, shotNow(reading, shot)).map(({ id }) => id) };
}

const LEFT = { rateLimits: { primary: { usedPercent: 1, resetsAt: 1_798_322_338 }, secondary: null } };
/** The next drawings, each once and in this order. With a `waitFor` none is there before that is released. */
export async function pretendDrawer({ at }: Studio, agents: Agents, count: number, waitFor?: string): Promise<void> {
  const pictures = await Promise.all(Array.from({ length: count }, async () => (await readFile(await paint(at(`${newId()}.png`)))).toString("base64")));
  await agents.play([...pictures.map((draw) => ({ tool: "codex", left: LEFT, draw, say: "Done.", once: true, ...(waitFor !== undefined && { waitFor }) }) as const), { left: LEFT, fail: "There is no drawing left." }]);
}
