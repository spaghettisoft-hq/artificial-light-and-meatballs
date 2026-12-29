// Two more scenes for a film that is there, against the real API and with pretend command line tools.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { buildFilm } from "../../web/src/film/index.ts";
import { isStandIn, standInMoves } from "../../web/src/production/stand-in.ts";
import type { DataOf, Entity } from "../../web/src/protocol/index.ts";
import { newId } from "../../web/src/protocol/index.ts";
import type { JobContext } from "../src/job.ts";
import { write } from "../src/jobs/write.ts";
import { useSecrets } from "../src/providers/secrets.ts";
import { Reading } from "../src/reading.ts";
import { Snapshot } from "../src/snapshot.ts";
import { Writes } from "../src/writes.ts";
import { checkMore } from "../src/writers/more.ts";
import { fakeAgents } from "./fake-agents.ts";
import { until } from "./fake-api.ts";
import { openStudio } from "./studio.ts";

const agents = await fakeAgents(await mkdtemp(join(tmpdir(), "alm-more-")));
const studio = await openStudio(undefined, "derive=0,voice=0,draw=0,place=0,mockup=0,produce=0");
const { api, http, library, folder } = studio;

const LINE = "Nobody touched the last meatball.";
const AIM = { x: 0.475, y: 0.225, w: 0.45, h: 0.45 };
type Written = Parameters<typeof checkMore>[0];
type Scene = Written["scenes"][number];
const scene = (title: string, line: string, more: Partial<Scene> = {}): Scene => ({
  title, action: "The cat looks away.", sound: "", place: "Kitchen", camera: "Close on the cat, holding still.", who: ["Cat"],
  beats: [{ speaker: "Cat", line, action: "", pause: 0.5, seconds: 0 }], ...more,
});
const TWO: Written = {
  looks: [{ name: "Cat", look: "A gray cat with sauce on its chin.", clothes: "None.", isReal: false }], places: [{ name: "Kitchen", look: "A small kitchen with a red table.", seating: "" }],
  scenes: [scene("The denial", "I was asleep."), scene("The chin", "That is lipstick.")],
};

async function owner(path: string, json: object, method = "POST"): Promise<Response> {
  return fetch(api + path, { method, headers: { "content-type": "application/json", "x-alm": "1" }, body: JSON.stringify(json) });
}
let writer = "";
/** Chooses who writes, and from here on every job of this test names them. */
async function choose(editor: string, more: { imagesBy?: string | null } = {}): Promise<void> {
  writer = editor;
  const answer = await owner("/api/settings", { writers: [editor], editor, ...more }, "PATCH");
  assert(answer.ok, await answer.text());
}
let pictures = 0;
/** A film as the first two steps of the onboarding leave it: one scene with a picture, a line and a move. */
async function firstScene(): Promise<{ projectId: string; frameAssetId: string }> {
  const file = join(folder, `cat-${++pictures}.png`);
  await writeFile(file, createHash("sha256").update(String(pictures)).digest());
  const [projectId, sceneId, beatId] = [newId(), newId(), newId()];
  await studio.create("project", { type: "commercial", title: "My first film", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, projectId);
  const frameAssetId = await studio.upload(file, { mime: "image/png", projectId });
  await studio.change("Start your first film", [
    { op: "create", kind: "scene", id: sceneId, projectId, data: { order: "a0", title: "", status: "open", action: "", sound: "", frameAssetId } },
    { op: "create", kind: "beat", id: beatId, projectId, data: { sceneId, order: "a0", line: LINE, action: "", advance: { type: "frames", frames: 72 }, gapFrames: 0, alternates: [], move: { from: { x: 0, y: 0, w: 1, h: 1 }, to: AIM } } },
  ]);
  return { projectId, frameAssetId };
}
/** Everything the director made, down to its last byte and its number of changes. */
const asItIs = (now: Snapshot, ids: ReadonlySet<string>): string => JSON.stringify(now.all.filter(({ id }) => ids.has(id)).toSorted((a, b) => (a.id < b.id ? -1 : 1)));
const read = (projectId: string) => Snapshot.read(http, projectId);
const theirs = (now: Snapshot): Set<string> => new Set(now.all.filter(({ kind, projectId }) => projectId === now.project.id && kind !== "job").map(({ id }) => id).concat(now.project.id));
const job = (projectId: string, input: object = {}, id = newId()): Promise<DataOf<"job">> => studio.run("write", { from: "film", add: 2, writer, ...input }, { id, project: projectId });
const linesOf = (now: Snapshot): string[] => now.scenes.flatMap(({ id }) => now.beatsOf(id).map(({ data }) => data.line));

it("adds exactly two scenes, and leaves the first as it is", async () => {
  await choose("anthropic");
  const { projectId, frameAssetId } = await firstScene();
  const before = await read(projectId);
  const ids = theirs(before);
  await agents.play([{ tool: "claude", say: TWO }, { fail: "Nobody asked for this one." }]);
  const done = await job(projectId, { run: newId() });
  assert.equal(done.status, "succeeded", done.error);
  assert.deepEqual([done.result?.replaced, done.result?.wroteBy], [0, "anthropic"]);
  const now = await read(projectId);
  assert.equal(asItIs(now, ids), asItIs(before, ids), "Not a byte of what was there is another one, and neither is the film itself.");
  assert.deepEqual(linesOf(now), [LINE, "I was asleep.", "That is lipstick."]);
  assert.deepEqual(now.scenes.map(({ data }) => data.title), ["", "The denial", "The chin"], "There is no closing card.");
  assert.deepEqual(now.list("shot").map(({ data }) => data.sceneId).toSorted(), (done.result?.sceneIds as string[]).toSorted());

  // It heard the words of the film, no picture, and what not to touch.
  const asked = await agents.requests();
  assert.deepEqual(asked.map(({ tool, pictures: sent }) => [tool, sent]), [["claude", 0]]);
  assert.match(asked[0]?.prompt ?? "", /The film so far\. It stays as it is[\s\S]*Nobody touched the last meatball\./);
  assert.match(asked[0]?.role ?? "", /exactly the next two scenes/);

  // Claude can't draw, so the first picture stands in, closer each time, and nobody else is asked to draw.
  const film = new Reading(now.all as Entity[]);
  assert.deepEqual(now.scenes.map((one) => [one.data.frameAssetId === frameAssetId, isStandIn(film, one)]), [[true, false], [true, true], [true, true]]);
  const boxes = now.scenes.slice(1).flatMap(({ id }) => now.beatsOf(id).flatMap(({ data }) => (data.move ? [data.move.from.w, data.move.to.w] : [])));
  assert.deepEqual(boxes, boxes.toSorted((a, b) => b - a));
  assert.equal(new Set(boxes).size, 4);
  assert(buildFilm(now.all as Entity[], { projectId }).segments.every(({ picture }) => picture.type === "still"), "All of it plays as pictures.");
  assert.deepEqual(now.list("job").filter(({ data }) => ["draw", "place", "mockup"].includes(data.type)), []);
});

it("sends nothing to anybody else who draws, and has Gemini draw once Gemini is chosen for it", async () => {
  for (const [imagesBy, wanted] of [["codex", undefined], ["google", "google"]] as const) {
    await choose("google", { imagesBy });
    const { projectId } = await firstScene();
    await agents.play([{ tool: "agy", say: TWO }, { fail: "Nobody asked for this one." }]);
    const done = await job(projectId, { run: newId() });
    assert.equal(done.status, "succeeded", done.error);
    const now = await read(projectId);
    const drawn = now.list("job").flatMap(({ data }) => (data.type === "draw" ? [(data.input.recipe as { provider: string }).provider] : []));
    assert.deepEqual([...new Set(drawn)], wanted ? [wanted] : []);
    assert.equal(now.scenes.slice(1).every((one) => isStandIn(new Reading(now.all as Entity[]), one)), wanted === undefined, "Without a drawing the first picture stands in.");
  }
  await choose("anthropic", { imagesBy: null });
});

it("has whoever can draw make the pictures, and then nothing stands in", async () => {
  await choose("openai");
  const { projectId } = await firstScene();
  await agents.play([{ tool: "codex", say: TWO }, { fail: "Nobody asked for this one." }]);
  const run = newId();
  const done = await job(projectId, { run });
  assert.equal(done.status, "succeeded", done.error);
  const now = await read(projectId);
  assert.deepEqual(now.scenes.map(({ data }) => data.frameAssetId !== undefined), [true, false, false]);
  const drawn = now.list("job").filter(({ data }) => data.type === "draw");
  assert(drawn.length > 0 && drawn.every(({ data }) => data.input.run === run && (done.result?.shotIds as string[]).includes(String(data.input.shotId))));
  for (const { data } of drawn) assert.deepEqual(data.input.sceneIds, done.result?.sceneIds, "And they go on to no other scene.");
});

it("takes no other number of scenes and no card, asks once more, and then nobody else", async () => {
  await choose("anthropic");
  const card = scene("The end", "", { camera: "", who: [], place: "", beats: [{ speaker: "On screen", line: "Dovetail", action: "", pause: 0, seconds: 2 }] });
  for (const scenes of [TWO.scenes.slice(0, 1), [...TWO.scenes, scene("One more", "Fine.")], [TWO.scenes[0]!, card]]) {
    const { projectId } = await firstScene();
    const before = await read(projectId);
    await agents.play([{ tool: "claude", say: { ...TWO, scenes } }, { fail: "Nobody asked for this one." }]);
    const done = await job(projectId, { run: newId() });
    assert.equal(done.status, "failed");
    assert.match(done.error ?? "", /^Claude answered with something ALM can't use/);
    const asked = await agents.requests();
    assert.deepEqual(asked.map(({ tool }) => tool), ["claude", "claude"]);
    assert.match(asked[1]?.prompt ?? "", /Your last answer could not be used/);
    const now = await read(projectId);
    assert.equal(asItIs(now, theirs(now)), asItIs(before, theirs(before)));
  }
  // The right answer the second time counts.
  const { projectId } = await firstScene();
  await agents.play([{ tool: "claude", when: "Your last answer could not be used", say: TWO }, { tool: "claude", say: { ...TWO, scenes: TWO.scenes.slice(0, 1) } }]);
  assert.equal((await job(projectId)).status, "succeeded");
  assert.equal((await read(projectId)).scenes.length, 3);
  assert.match(checkMore({ ...TWO, scenes: [...TWO.scenes, card] }) ?? "", /exactly 2 new scenes, and there are 3; “The end” is a card/);
  for (const add of [1, 3]) assert.equal((await owner("/api/jobs", { id: newId(), type: "write", projectId, input: { from: "film", add, writer } })).status, 422);
});

it("has nobody stand in for the one who was chosen", async () => {
  await choose("google");
  const { projectId } = await firstScene();
  await agents.play([{ tool: "agy", fail: "not logged in" }, { say: TWO }]);
  const done = await job(projectId);
  assert.deepEqual([done.status, (await agents.requests()).every(({ tool }) => tool === "agy")], ["failed", true]);
  assert.equal((await read(projectId)).scenes.length, 1);
});

it("sends the film to nobody when Settings has somebody else by the time it is written", async () => {
  await choose("anthropic");
  const never = new AbortController().signal;
  const { projectId } = await firstScene();
  const before = await read(projectId);
  await agents.play([{ say: TWO }]);
  // As ALM has it in line, from when it was asked for.
  const input = { from: "film", add: 2, writer: "anthropic", run: newId(), settings: { writers: ["anthropic"], editor: "anthropic" } } as const;
  // On another device they choose somebody else.
  for (const now of ["openai", "google"]) {
    await choose(now);
    await assert.rejects(write.run(contextFor(newId(), projectId, never), input), /^JobError: Claude isn't who writes in Settings any more, so nothing was sent to anybody\./);
  }
  // Nor does one go out whose own settings have another writer than the job names.
  await choose("anthropic");
  await assert.rejects(write.run(contextFor(newId(), projectId, never), { ...input, settings: { writers: ["openai"], editor: "openai" } }), /nothing was sent to anybody/);
  // It is late for ALM too, which has never heard of this one.
  await choose("openai");
  const late = await owner("/api/jobs", { id: newId(), type: "write", projectId, input: { from: "film", add: 2, writer: "anthropic" } });
  assert.deepEqual([late.status, ((await late.json()) as { error: { code: string } }).error.code], [422, "other_writer"]);
  assert.deepEqual(await agents.requests(), []);
  const now = await read(projectId);
  assert.equal(asItIs(now, theirs(now)), asItIs(before, theirs(before)));

  // Back at who was asked, it is written by them.
  await choose("anthropic");
  await write.run(contextFor(newId(), projectId, never), input);
  assert.deepEqual((await agents.requests()).map(({ tool }) => tool), ["claude"]);
});

/** The job as another worker gets it. `lands` is called instead of the change that brings the scenes. */
function contextFor(id: string, projectId: string, signal: AbortSignal, onLanding?: (send: () => Promise<void>) => Promise<void>): JobContext {
  const real = new Writes(library, id, {});
  const signed = { change: (...change: Parameters<Writes["change"]>) => (onLanding ? onLanding(() => real.change(...change)) : real.change(...change)) };
  const writes = Object.assign(Object.create(real) as Writes, { signedBy: () => signed as Writes });
  return { http, library, jobId: id, attempt: 1, projectId, writes, signal, folder, progress: () => undefined } as unknown as JobContext;
}

it("has three scenes in the end, wherever the worker died", async () => {
  await choose("anthropic");
  const input = { from: "film", add: 2, writer, settings: { writers: ["anthropic"], editor: "anthropic" } };
  const never = new AbortController().signal;
  const moments: Record<string, (send: () => Promise<void>) => Promise<void>> = {
    "before they landed": () => Promise.reject(new Error("The worker is gone.")),
    "after they landed": async (send) => {
      await send();
      throw new Error("The worker is gone.");
    },
  };
  for (const [moment, dies] of Object.entries(moments)) {
    const { projectId } = await firstScene();
    const id = newId();
    await agents.play([{ tool: "claude", say: TWO, once: true }, { tool: "claude", say: { ...TWO, scenes: [scene("Other", "Other words."), scene("Again", "And others.")] } }]);
    await assert.rejects(write.run(contextFor(id, projectId, never, dies), input), /The worker is gone/, moment);
    const [first, second] = [await write.run(contextFor(id, projectId, never), input), await write.run(contextFor(id, projectId, never), input)];
    assert.deepEqual(first.sceneIds, second.sceneIds, moment);
    const now = await read(projectId);
    const isIn = moment === "after they landed";
    assert.deepEqual(linesOf(now), [LINE, ...(isIn ? ["I was asleep.", "That is lipstick."] : ["Other words.", "And others."])], moment);
    assert.deepEqual([now.scenes.length, now.list("beat").length, now.list("shot").length], [3, 3, 2], moment);
    assert.equal((await agents.requests()).length, isIn ? 1 : 2, moment);
  }
  // In the middle of the question.
  const { projectId } = await firstScene();
  const id = newId();
  await agents.play([{ tool: "claude", hang: true, once: true }, { tool: "claude", say: TWO }]);
  const dying = new AbortController();
  const gone = write.run(contextFor(id, projectId, dying.signal), input);
  gone.catch(() => undefined);
  await until(async () => (await agents.requests()).length > 0, "the question");
  dying.abort(new Error("The worker is gone."));
  await assert.rejects(gone);
  await write.run(contextFor(id, projectId, never), input);
  assert.deepEqual(linesOf(await read(projectId)), [LINE, "I was asleep.", "That is lipstick."]);
});

it("stops at the monthly cap before anything is sent, and asks nobody else", async () => {
  useSecrets({ get: () => Promise.resolve("sk-made-up-for-this-test") });
  await owner("/api/secrets/openai", { value: "sk-made-up-for-this-test" }, "PUT");
  await owner("/api/providers/openai/cap", { capHundredths: 1 }, "PUT");
  await choose("openai-api");
  const { projectId } = await firstScene();
  const before = await read(projectId);
  await agents.play([{ say: TWO }]);
  const done = await job(projectId, { run: newId() });
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /has \$0\.01 left/);
  assert.deepEqual(await agents.requests(), []);
  const now = await read(projectId);
  assert.equal(asItIs(now, theirs(now)), asItIs(before, theirs(before)));
  const { caps } = (await (await fetch(`${api}/api/providers/caps`)).json()) as { caps: { provider: string; spentHundredths: number; reservedHundredths: number }[] };
  const cap = caps.find(({ provider }) => provider === "openai");
  assert.deepEqual([cap?.spentHundredths, cap?.reservedHundredths], [0, 0]);
});

it("moves in on what they aimed at, and never out of the picture", () => {
  for (const aim of [undefined, AIM, { x: 0.55, y: 0.55, w: 0.45, h: 0.45 }, { x: 0, y: 0, w: 0.25, h: 0.25 }]) {
    for (const [index, lines] of [[0, 1], [1, 3], [2, 1]] as const) {
      const moves = standInMoves(aim, index, lines);
      assert.equal(moves.length, lines);
      moves.forEach(({ from, to }, at) => {
        for (const { x, y, w, h } of [from, to]) assert(x >= 0 && y >= 0 && x + w <= 1.001 && y + h <= 1.001 && w === h && w < 1);
        assert(to.w < from.w);
        if (at > 0) assert.deepEqual(from, moves[at - 1]?.to, "One line goes on where the last one ended.");
      });
    }
  }
});
