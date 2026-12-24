// A note on one scene, against the real API, with pretend agents that answer and draw.
import assert from "node:assert/strict";
import { it } from "node:test";
import { ffmpeg } from "../../../engines/tool.ts";
import { listOf, type Wish } from "../../web/src/cards/note.ts";
import { drawingOf, drawnFrom, freeDrawings, wishIn } from "../../web/src/production/drawing.ts";
import { drawMarks } from "../src/jobs/marks.ts";
import { type EntityOf, newId, type Op } from "../../web/src/protocol/index.ts";
import { beatsOf, shotsOf } from "../../web/src/story/read.ts";
import { Reading } from "../src/reading.ts";
import type { JobContext } from "../src/job.ts";
import { tuneScene } from "../src/crew/tune.ts";
import { Refused } from "../src/http.ts";
import { Writes } from "../src/writes.ts";
import { Snapshot } from "../src/snapshot.ts";
import { until } from "./fake-api.ts";
import { fakeAgents } from "./fake-agents.ts";
import { openStudio } from "./studio.ts";

const { api, at, http, library, projectId, change, create, patch, ask } = await openStudio();
const agents = await fakeAgents(at("agents"));

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const drawing = { tool: "codex", left: { rateLimits: { primary: { usedPercent: 1, resetsAt: 1_798_322_338 }, secondary: null, credits: { hasCredits: true } } }, draw: PNG, say: "Done." } as const;

const kit = await create("brand", { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], sonicAssetIds: [], endCards: [], look: "Everything is made of wool felt." }, newId(), null);
const person = (name: string) => create("character", { name, description: `${name} the puppet`, notes: [], wardrobe: "a green sweater", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
const [host, percy] = [await person("Host"), await person("Percy")];

const now = async (): Promise<Snapshot> => Snapshot.read(http, projectId);
const project = (await now()).project;
await patch(project, { brandId: kit.id });

let count = 0;
/** A scene with a shot and two lines, drawn as the studio draws it. */
async function newScene(title: string): Promise<{ id: string; lines: string[]; shotId: string; first: string }> {
  const [id, a, b, shotId] = [newId(), newId(), newId(), newId()];
  const line = (beatId: string, order: string, speaker: string, words: string): Op => ({ op: "create", kind: "beat", id: beatId, projectId, data: { sceneId: id, order, speaker, line: words, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } });
  await change("A scene", [
    { op: "create", kind: "scene", id, projectId, data: { order: `a${++count}`, title, status: "open", action: "Two people on a sofa.", sound: "" } },
    line(a, "a0", "Host", "So where do the likes go?"), line(b, "a1", "Percy", "There is no feed."),
    { op: "create", kind: "shot", id: shotId, projectId, data: { sceneId: id, order: "a0", beatIds: [a, b], title: "", camera: "Medium shot, eye level", prompt: "", characterIds: [host.id, percy.id], params: {}, frames: 96 } },
  ]);
  await agents.play([drawing]);
  await note(id, { redraw: true, reply: "Drawn." });
  return { id, lines: [a, b], shotId, first: (await shown(id))! };
}

const asIs = async (sceneId: string) => {
  const { scene, beats, shot } = await whole(sceneId);
  return {
    title: scene.data.title, action: scene.data.action, sound: scene.data.sound, camera: shot?.data.camera ?? "", who: ["Host", "Percy"], redraw: false, elsewhere: [] as object[], reply: "Done.",
    lines: beats.map(({ data }, index) => ({ number: index + 1, speaker: data.speaker ?? "", line: data.line, action: data.action })),
  };
};
async function whole(sceneId: string): Promise<{ store: Reading; scene: EntityOf<"scene">; beats: readonly EntityOf<"beat">[]; shot: EntityOf<"shot"> | undefined }> {
  const store = new Reading((await now()).all);
  const scene = store.get("scene", sceneId);
  assert(scene);
  return { store, scene, beats: beatsOf(store, scene), shot: shotsOf(store, scene)[0] };
}
/** The take on the scene's card. */
const shown = async (sceneId: string): Promise<string | undefined> => {
  const { store, scene } = await whole(sceneId);
  return drawingOf(store, scene)?.take.id;
};
const drawn = (): Promise<unknown> => until(async () => (await now()).list("job").every(({ data }) => data.type !== "draw" || !["queued", "running"].includes(data.status)), "the drawings");

type Wanted = Awaited<ReturnType<typeof asIs>>;
/** Says something about a scene. The pretend crew gives this back, and he waits for the drawing too. */
async function note(sceneId: string, wanted: Partial<Wanted>, words = "closer") {
  await agents.play([{ tool: "claude", say: { ...(await asIs(sceneId)), ...wanted } }, drawing]);
  const job = await (await ask("crew", { prompt: words, context: { ask: "scene", sceneId } })).ended();
  assert.equal(job.status, "succeeded", job.error);
  await drawn();
  return job.result as { reply: string; changeIds: string[]; places: { label: string; href?: string }[] };
}
async function undo(changeIds: readonly string[]): Promise<void> {
  for (const id of changeIds.toReversed()) {
    const response = await fetch(`${api}/api/changes/${id}/revert`, { method: "POST", headers: { "x-alm": "1", "content-type": "application/json" }, body: JSON.stringify({ id: newId() }) });
    assert(response.ok, await response.text());
  }
}
/** Everything in the film but one scene, its lines and its pictures. */
const others = async (sceneId: string): Promise<string> => {
  const all = await now();
  const shots = all.list("shot").filter(({ data }) => data.sceneId === sceneId).map(({ id }) => id);
  const isOurs = ({ id, kind, data }: (typeof all.all)[number]) => id === sceneId || ("sceneId" in data && data.sceneId === sceneId) || (kind === "take" && shots.includes(data.shotId)) || kind === "job" || kind === "asset";
  return JSON.stringify(all.all.filter((one) => !isOurs(one)));
};

const one = await newScene("No feed, no likes");
const two = await newScene("Host storms out");

it("changes that scene and nothing in the others, and one undo takes back the words and the drawing", async () => {
  const [before, rest] = [await whole(one.id), await others(one.id)];
  const { lines } = await asIs(one.id);
  const made = await note(one.id, { camera: "Close-up on Percy, low angle", action: "Percy leans in over the table.", lines: [{ ...lines[1]!, line: "There is no feed, Gail." }, { number: 0, speaker: "Host", line: "None?", action: "" }], redraw: true, reply: "Closer on Percy, and shorter." });
  assert.equal(made.reply, "Closer on Percy, and shorter.");
  assert.equal(made.changeIds.length, 1);
  assert.equal(await others(one.id), rest, "Nothing else moved.");
  const after = await whole(one.id);
  assert.deepEqual(after.beats.map(({ data }) => `${data.speaker}: ${data.line}`), ["Percy: There is no feed, Gail.", "Host: None?"]);
  assert.deepEqual(after.shot?.data.beatIds, after.beats.map(({ id }) => id));
  const next = await shown(one.id);
  assert.notEqual(next, one.first);
  const { recipe } = (await now()).get("take", next)!.data;
  assert.match(recipe.prompt, /^Everything is made of wool felt\.[\s\S]*Percy leans in over the table[\s\S]*Close-up on Percy, low angle/);
  assert.equal(recipe.params.over, one.first, "The old one stays up while this is drawn.");
  assert.deepEqual(recipe.params.from, { takeId: one.first, change: "closer" });
  const artist = (await agents.requests()).find(({ tool }) => tool === "codex");
  assert.equal(artist?.pictures, 1, "The picture he is looking at goes along.");
  assert.match(artist?.prompt ?? "", /this same frame as it was drawn before\. Keep it: [\s\S]*What the director wants different: "closer"/);

  await undo(made.changeIds);
  const back = await whole(one.id);
  assert.deepEqual([back.scene.data, back.beats.map(({ data }) => data), back.shot?.data.camera, back.shot?.data.beatIds], [before.scene.data, before.beats.map(({ data }) => data), before.shot?.data.camera, before.shot?.data.beatIds]);
  assert.equal(await shown(one.id), one.first);
});

it("keeps what he typed while the crew was at it, and does the rest", async () => {
  const wanted = { ...(await asIs(two.id)), action: "The host stands up.", camera: "Wide shot, high angle", redraw: true, reply: "He is on his feet." };
  wanted.lines = wanted.lines.map((line) => ({ ...line, line: `${line.line} Really.` }));
  await agents.play([{ tool: "claude", say: wanted, waitFor: "typed" }, drawing]);
  const job = await ask("crew", { prompt: "he should stand", context: { ask: "scene", sceneId: two.id } });
  await until(async () => (await agents.requests()).length === 1, "the crew to read it");
  const { beats, scene } = await whole(two.id);
  await patch(beats[0]!, { line: "His own words." });
  await patch(scene, { title: "His own title" });
  await agents.release("typed");
  const { result } = await job.ended();
  await drawn();
  const after = await whole(two.id);
  assert.deepEqual(after.beats.map(({ data }) => data.line), ["His own words.", "There is no feed. Really."]);
  assert.deepEqual([after.scene.data.title, after.scene.data.action, after.shot?.data.camera], ["His own title", "The host stands up.", "Wide shot, high angle"]);
  assert.equal(result?.reply, "He is on his feet. What you typed in the meantime stays.");
  assert.match((await now()).get("take", await shown(two.id))!.data.recipe.prompt, /His own title/, "It is drawn from his words.");
});

it("leaves the look and the people alone, and says where they are", async () => {
  const rest = await others("");
  const made = await note(one.id, { redraw: true, elsewhere: [{ what: "look", name: "" }, { what: "person", name: "percy" }], reply: "What Percy wears is on Percy’s page." }, "make it a cartoon and give him a red shirt");
  assert.deepEqual(made, { reply: "What Percy wears is on Percy’s page.", changeIds: [], places: [{ label: "Open the look", href: `/products/${kit.id}` }, { label: "Open Percy", href: `/cast/${percy.id}` }] });
  assert.equal(await others(""), rest);
});

it("draws nothing for a word that nobody sees, and takes somebody out of the picture", async () => {
  const before = await shown(one.id);
  const { lines } = await asIs(one.id);
  await note(one.id, { lines: lines.map((line) => ({ ...line, line: line.line.toUpperCase() })) }, "louder");
  assert.equal(await shown(one.id), before);
  await note(one.id, { who: ["Host"] }, "without Percy");
  const take = (await now()).get("take", await shown(one.id))!;
  assert.notEqual(take.id, before);
  assert.doesNotMatch(take.data.recipe.prompt, /Percy the puppet/);
});

it("takes two notes on one scene in turn, and several scenes at once", async () => {
  const both = await asIs(one.id);
  await agents.play([
    { tool: "claude", when: "the director says is off\n\nfirst", say: { ...both, title: "First" }, waitFor: "first" },
    { tool: "claude", when: "the director says is off\n\nsecond", say: { ...both, title: "Second" } },
    { tool: "claude", when: "the director says is off\n\nother", say: { ...(await asIs(two.id)), title: "Other" } },
    drawing,
  ]);
  const say = (prompt: string, sceneId: string) => ask("crew", { prompt, context: { ask: "scene", sceneId } });
  const first = await say("first", one.id);
  const second = await say("second", one.id);
  const other = await say("other", two.id);
  assert.equal((await other.ended()).status, "succeeded", "It waits for neither.");
  assert.equal((await whole(two.id)).scene.data.title, "Other");
  await agents.release("first");
  await Promise.all([first.ended(), second.ended()]);
  await drawn();
  assert.equal((await whole(one.id)).scene.data.title, "Second");
});

/** What a job gets, with writes of our own in it. */
function contextWith(writes: (jobId: string, hold: { signal: AbortSignal }) => Writes): { ctx: JobContext } {
  const jobId = newId();
  const { signal } = new AbortController();
  return { ctx: { http, library, jobId, projectId, folder: at("agents"), signal, confirm: async () => undefined, progress: () => undefined, writes: writes(jobId, { signal }) } as unknown as JobContext };
}

it("keeps a camera he changes while the old drawing gets its name", async () => {
  const { id, shotId } = await newScene("The porch");
  /** The director is a moment faster than the crew's own change. */
  class Interrupted extends Writes {
    override signedBy = (): Writes => this;
    override async change(step: string, label: string, ops: Op[]): Promise<void> {
      await super.change(step, label, ops);
      if (step === "drawing") await patch((await now()).get("shot", shotId)!, { camera: "His own camera" });
    }
  }
  const { ctx } = contextWith((jobId, hold) => new Interrupted(library, jobId, hold));
  await agents.play([{ tool: "claude", say: { ...(await asIs(id)), action: "They stand.", camera: "Wide shot, high angle", redraw: true } }, drawing]);
  const { reply } = await tuneScene(ctx, id, "let them stand");
  await drawn();
  const { scene, shot } = await whole(id);
  assert.deepEqual([shot?.data.camera, scene.data.action], ["His own camera", "They stand."]);
  assert.match(reply, /What you typed in the meantime stays\.$/);
});

it("still names the old drawing when the first try collided, so one undo has it back", async () => {
  const { id, first } = await newScene("The garden");
  let isFirst = true;
  class Interrupted extends Writes {
    override signedBy = (): Writes => this;
    override async change(step: string, label: string, ops: Op[]): Promise<void> {
      if (step === "drawing" && isFirst) {
        isFirst = false;
        throw new Refused(409, "conflict", "This changed since.", undefined);
      }
      await super.change(step, label, ops);
    }
  }
  const { ctx } = contextWith((jobId, hold) => new Interrupted(library, jobId, hold));
  await agents.play([{ tool: "claude", say: { ...(await asIs(id)), action: "They stand.", redraw: true } }, drawing]);
  const { changeIds } = await tuneScene(ctx, id, "let them stand");
  await drawn();
  assert.notEqual(await shown(id), first);
  await undo(changeIds);
  assert.equal(await shown(id), first);
});

it("puts who he asked for in the first shot of a scene that had none", async () => {
  const [id, line] = [newId(), newId()];
  await change("A scene", [
    { op: "create", kind: "scene", id, projectId, data: { order: "a9", title: "No shot yet", status: "open", action: "A sofa.", sound: "" } },
    { op: "create", kind: "beat", id: line, projectId, data: { sceneId: id, order: "a0", speaker: "Host", line: "So?", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } },
  ]);
  await agents.play([{ tool: "claude", say: { ...(await asIs(id)), who: ["Percy"], camera: "Close-up on Percy", redraw: true } }, drawing]);
  await (await ask("crew", { prompt: "show Percy listening, not the host", context: { ask: "scene", sceneId: id } })).ended();
  await drawn();
  const asked = (await agents.requests()).find(({ tool }) => tool === "claude");
  assert.match(asked?.prompt ?? "", /"who":\["Host"\]/, "It hears who is in it now.");
  const { shot } = await whole(id);
  assert.deepEqual([shot?.data.characterIds, shot?.data.leftOutIds], [[percy.id], [host.id]]);
});

it("doesn't cut a line he gave a gesture meanwhile", async () => {
  const { id, lines } = await newScene("The bench");
  const wanted = await asIs(id);
  await agents.play([{ tool: "claude", say: { ...wanted, lines: [wanted.lines[0]!] }, waitFor: "gesture" }, drawing]);
  const job = await ask("crew", { prompt: "cut the last line", context: { ask: "scene", sceneId: id } });
  await until(async () => (await agents.requests()).length === 1, "the crew to read it");
  await patch((await now()).get("beat", lines[1]!)!, { gesture: "Shrugs" });
  await agents.release("gesture");
  const { result } = await job.ended();
  assert.equal((await now()).get("beat", lines[1]!)?.data.gesture, "Shrugs");
  assert.match(String(result?.reply), /yours stays/);
});

it("takes somebody out of every shot of the scene", async () => {
  const { id, lines, shotId } = await newScene("Two of them");
  const { shot } = await whole(id);
  await patch(shot!, { beatIds: [lines[0]!] });
  const second = await create("shot", { ...shot!.data, order: "a1", beatIds: [lines[1]!], pickedTakeId: undefined });
  await note(id, { who: ["Host"] }, "without Percy");
  const store = new Reading((await now()).all);
  for (const each of [shotId, second.id]) assert.deepEqual([store.get("shot", each)?.data.characterIds, store.get("shot", each)?.data.leftOutIds], [[host.id], [percy.id]]);
  assert.doesNotMatch(store.get("take", await shown(id))!.data.recipe.prompt, /Percy the puppet/);
});

it("gives a black card no shot, and a new line the shot of the line before it", async () => {
  const [card, words] = [newId(), newId()];
  await change("A card", [
    { op: "create", kind: "scene", id: card, projectId, data: { order: "a8", title: "Outro", status: "open", action: "", sound: "" } },
    { op: "create", kind: "beat", id: words, projectId, data: { sceneId: card, order: "a0", speaker: "On screen", line: "No feeds, no likes.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } },
  ]);
  await note(card, { who: [], redraw: true, lines: [{ number: 1, speaker: "On screen", line: "No feeds.", action: "" }] }, "shorter");
  const after = await whole(card);
  assert.deepEqual([after.beats.map(({ data }) => data.line), after.shot], [["No feeds."], undefined]);
  // Somebody speaks over it now, and the shot says that they aren't in the picture. So it is still a card.
  await note(card, { who: [], redraw: true, lines: [{ number: 1, speaker: "On screen", line: "No feeds.", action: "" }, { number: 0, speaker: "Percy", line: "Call somebody.", action: "" }] }, "Percy says something over it");
  const spoken = await whole(card);
  assert.deepEqual([spoken.shot?.data.characterIds, spoken.shot?.data.leftOutIds?.length, spoken.shot?.data.camera], [[], 1, ""]);
  assert.equal(await shown(card), undefined);

  const three = await newScene("Two shots");
  const { shot } = await whole(three.id);
  await patch(shot!, { beatIds: [three.lines[0]!] });
  const second = await create("shot", { ...shot!.data, order: "a1", beatIds: [three.lines[1]!], pickedTakeId: undefined });
  const { lines } = await asIs(three.id);
  await note(three.id, { lines: [...lines, { number: 0, speaker: "Host", line: "None?", action: "" }] }, "let him ask again");
  const { beats, store } = await whole(three.id);
  assert.deepEqual([store.get("shot", three.shotId)?.data.beatIds, store.get("shot", second.id)?.data.beatIds], [[three.lines[0]], [three.lines[1], beats[2]?.id]]);
});

it("changes nothing in an approved scene", async () => {
  const { scene } = await whole(two.id);
  await patch(scene, { status: "approved" });
  await agents.play([]);
  const job = await (await ask("crew", { prompt: "closer", context: { ask: "scene", sceneId: two.id } })).ended();
  assert.deepEqual([job.status, job.error], ["failed", "That scene is approved. Set it back to Revise first."]);
  assert.equal((await agents.requests()).length, 0);
});

it("sends the picture twice when he drew on it, clean and with his marks, and what he said by their numbers", async () => {
  const { id, shotId, first } = await newScene("Under the podium");
  const store = new Reading((await now()).all);
  const [shot, take, takeId] = [store.get("shot", shotId)!, store.get("take", first)!, newId()];
  const marks = [{ id: newId(), at: 1, shape: "circle" as const, box: { x: 0.2, y: 0.2, w: 0.4, h: 0.4 }, points: [[0.2, 0.4], [0.6, 0.4], [0.2, 0.4]] as [number, number][] }];
  const said: Wish = { marks, seen: ["A phone."], sentences: [{ text: "This has to be a phone.", marks: [1] }, { text: "He says it louder.", marks: [], isHeard: true }] };
  const send = async (note: Wish, isFirst = false) => {
    await agents.play([drawing]);
    const [plain] = freeDrawings(store, projectId, [shot], [isFirst ? newId() : takeId], undefined, note);
    await (await ask("draw", isFirst ? plain! : drawnFrom(store, shot, take, listOf(note), plain!))).ended();
    return (await agents.requests()).find(({ tool }) => tool === "codex")!;
  };
  const artist = await send(said);
  assert.equal(artist.pictures, 2);
  assert.match(artist.prompt, /What the director wants different: \n\nMark 1: This has to be a phone\.\nIn short: A phone\.\n\nChange that[\s\S]*Picture 2 that comes with this is that same frame with the director's marks on it/);
  assert.doesNotMatch(artist.prompt, /louder/, "What is only heard says nothing about a picture.");
  assert.deepEqual(wishIn((await now()).get("take", takeId)!)?.sentences, said.sentences, "It stays with the picture that came of it.");
  assert.equal(await shown(id), takeId);
  // Without a picture to start from, what he said still counts.
  assert.match((await send({ ...said, marks: [] }, true)).prompt, /This is what the director said about this frame:\n\n/);
});

it("draws his marks on a copy of the picture, where he drew them", async () => {
  await ffmpeg(["-y", "-f", "lavfi", "-i", "color=c=0x203040:s=1600x800", "-frames:v", "1", at("plain.png")]);
  const path = await drawMarks({ path: at("plain.png"), mime: "image/png" }, { sentences: [], marks: [{ id: "m", at: 1, shape: "arrow", box: { x: 0.77, y: 0.44, w: 0.06, h: 0.12 }, points: [[0.2, 0.5], [0.8, 0.5]] }] }, { folder: at("."), signal: AbortSignal.timeout(20_000) });
  const color = async (x: number, y: number) => [...(await ffmpeg(["-i", path, "-vf", `crop=1:1:${x}:${y},format=rgb24`, "-f", "rawvideo", "-"]))];
  const isNear = (all: number[], wanted: number[]) => all.every((each, index) => Math.abs(each - (wanted[index] ?? 0)) < 4);
  assert(isNear(await color(800, 400), [0xff, 0x3d, 0x8b]), "The line is his pink.");
  assert(isNear(await color(800, 160), [0x20, 0x30, 0x40]), "The picture is as it was.");
});
