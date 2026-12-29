// Writers, the crew, notes and the panel against the real API, with pretend command line tools.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, it } from "node:test";
import { fileURLToPath } from "node:url";
import { FileCache } from "../../../engines/cache.ts";
import { numberedClip } from "../../../engines/test/helpers.ts";
import type { DataOf, EntityOf, Kind } from "../../web/src/protocol/index.ts";
import { newId } from "../../web/src/protocol/index.ts";
import { drawNext, follow } from "../src/chain.ts";
import { readConfig } from "../src/config.ts";
import { privateRanges } from "../src/panel/frames.ts";
import { Files, type NewAsset } from "../src/files.ts";
import { Away, Http, Refused } from "../src/http.ts";
import { crew } from "../src/jobs/crew.ts";
import { derive } from "../src/jobs/derive.ts";
import { draw, whoIsWho } from "../src/jobs/draw.ts";
import { momentOf, notes } from "../src/jobs/notes.ts";
import { panel } from "../src/jobs/panel.ts";
import { place } from "../src/jobs/place.ts";
import { pitch } from "../src/jobs/pitch.ts";
import { withKept } from "../src/writers/card.ts";
import { CutReader } from "../src/writers/cut.ts";
import { makeScript } from "../src/writers/editor.ts";
import { develop } from "../src/jobs/develop.ts";
import { mockup } from "../src/jobs/mockup.ts";
import { write } from "../src/jobs/write.ts";
import type { JobContext } from "../src/job.ts";
import { Library } from "../src/library.ts";
import { Snapshot } from "../src/snapshot.ts";
import { Writes } from "../src/writes.ts";
import { twoSentences } from "../src/crew/words.ts";
import { startWorker } from "../src/start.ts";
import { signedFor, until } from "./fake-api.ts";
import { fakeAgents } from "./fake-agents.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-crew-"));
const agents = await fakeAgents(folder);
const script = fileURLToPath(new URL("../../../scripts/dev-stack.mjs", import.meta.url));
const stack = spawn(process.execPath, [script, "--json", "--web", "none", "--no-seed"], { stdio: ["ignore", "pipe", "inherit"] });
const { api, sessionFile } = await new Promise<{ api: string; sessionFile: string }>((resolve, reject) => {
  stack.stdout.once("data", (line: Buffer) => resolve(JSON.parse(line.toString())));
  stack.once("exit", () => reject(new Error("The dev stack didn't start.")));
});
const worker = await startWorker(readConfig({ ALM_SESSION_FILE: sessionFile, ALM_WORK_DIR: join(folder, "work"), ALM_WORKER_NAME: "test-worker", ALM_CONCURRENCY: "derive=2" }), [pitch, write, crew, notes, panel, draw, derive, place]);
after(async () => {
  await worker.stop();
  const gone = new Promise((resolve) => stack.once("exit", resolve));
  stack.kill("SIGTERM");
  await gone;
  await rm(folder, { recursive: true, force: true });
});

const http = new Http(signedFor(api), "tester");
const library = new Library(http);
const derived = (id: string) =>
  until(async () => {
    const asset = await library.find("asset", id, null);
    return asset && Object.keys(asset.data.derived).length > 0 && asset;
  }, "an asset to be prepared", 60_000);
/** Without an agent's name on it, a change is the director's. */
async function owner(path: string, json: object, method = "POST"): Promise<void> {
  const response = await fetch(api + path, { method, headers: { "content-type": "application/json", "x-alm": "1" }, body: JSON.stringify(json) });
  if (!response.ok) throw new Error(await response.text());
}
const change = (ops: object[]) => owner("/api/changes", { id: newId(), label: "Test", ops });
const patch = ({ id, rev }: { id: string; rev: number }, fields: object) => change([{ op: "patch", id, baseRev: rev, patch: fields }]);

async function newProject(): Promise<string> {
  const id = newId();
  const data: DataOf<"project"> = { type: "commercial", title: "An umbrella", idea: "An umbrella that comes back.", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
  await change([{ op: "create", kind: "project", id, projectId: null, data }]);
  return id;
}
async function make<K extends Kind>(projectId: string, kind: K, data: DataOf<K>): Promise<EntityOf<K>> {
  const id = newId();
  await change([{ op: "create", kind, id, projectId, data }]);
  return get(projectId, kind, id);
}
async function get<K extends Kind>(projectId: string, kind: K, id: string): Promise<EntityOf<K>> {
  const found = (await Snapshot.read(http, projectId)).get(kind, id);
  assert(found, `a ${kind}`);
  return found;
}
async function run(projectId: string, type: string, input: object): Promise<DataOf<"job">> {
  const id = newId();
  await owner("/api/jobs", { id, type, projectId, input });
  return until(async () => {
    const { data } = await get(projectId, "job", id);
    return !["queued", "running"].includes(data.status) && data;
  }, `a ${type} job`, 60_000);
}

const pitched = (title: string) => ({
  title, premise: "A man loses it. It comes back.", why: "He never learns.",
  parts: [
    { rows: ["R1"], name: "The loss", what: "He says where it is.", approach: "", lines: [{ row: "R1", speaker: "Wife", text: `Where is it? (${title})`, action: "" }, { row: "", speaker: "Man", text: "On the bus. It's going round.", action: "Proud" }] },
    { rows: [], name: "The bus", what: "It goes by.", approach: "We see it.", lines: [{ row: "", speaker: "", text: "", action: "The bus goes by." }] },
  ],
});
const scene = (order: string, title: string): DataOf<"scene"> => ({ order, title, status: "open", action: "", sound: "" });
const beat = (sceneId: string, order: string, line: string): DataOf<"beat"> => ({ sceneId, order, line, speaker: "Man", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });

// With two at a time a test sees what waits.
before(() => owner("/api/settings", { drawingsAtOnce: 2 }, "PATCH"));

it("gets a pitch from each writer, keeps what he kept, and carries on when one can't write", async () => {
  const projectId = await newProject();
  const person: DataOf<"character"> = { name: "Gail", description: "Married to him.", notes: [], wardrobe: "a robe", mannerisms: "", referenceAssetIds: [], likeness: "fictional" };
  await make(projectId, "character", { ...person, notes: [{ id: "n1", text: "Never raises her voice", author: { type: "owner", name: "Bruno" }, at: "2026-12-22T00:00:00Z" }] });
  await make(projectId, "character", { ...person, name: "Percy", likeness: "blocked" });
  await agents.play([{ tool: "claude", say: pitched("Claude's") }, { tool: "codex", fail: "usage limit reached" }, { tool: "agy", say: pitched("Gemini's") }]);
  const job = await run(projectId, "pitch", { round: 1, writers: [] });
  assert.equal(job.status, "succeeded", job.error);
  assert.deepEqual(job.result?.problems, ["Codex has used up its subscription for now."]);
  const pitches = (await Snapshot.read(http, projectId)).list("pitch");
  const by = (vendor: string) => pitches.find(({ data }) => data.writer.vendor === vendor)!;
  assert.deepEqual([by("anthropic"), by("openai"), by("google")].map(({ data }) => data.status), ["ready", "failed", "ready"]);
  assert.equal(by("openai").data.why, "Codex has used up its subscription for now.");
  const { lines, parts } = by("anthropic").data;
  assert.deepEqual(parts!.map(({ name, rows, approach }) => [name, rows, approach]), [["The loss", ["R1"], undefined], ["The bus", [], "We see it."]]);
  assert.deepEqual(lines.map(({ part, row }) => [part, row]), [[parts![0]!.id, "R1"], [parts![0]!.id, undefined], [parts![1]!.id, undefined]]);
  assert.equal(new Set(pitches.flatMap(({ data }) => data.lines.map(({ id }) => id))).size, 6, "Line ids are unique across pitches.");
  const asked = await agents.requests();
  assert.equal(new Set(asked.map(({ role }) => /Your angle: ([^.*]+)/.exec(role)?.[1])).size, 3, "Nobody shares an angle.");
  assert(asked.every(({ prompt }) => !prompt.includes("Claude's")), "Nobody sees another pitch.");
  assert(asked.every(({ prompt }) => prompt.includes("Gail. Married to him. Never raises her voice. Wears: a robe.") && !prompt.includes("Percy")), "The cast, and nobody who is blocked.");

  // Another round knows what he kept and what he passed on.
  const his = by("google");
  await patch(his, { lines: his.data.lines.map((line, index) => ({ ...line, kept: index === 1 })) });
  await patch(by("anthropic"), { status: "passed" });
  await agents.play([{ say: pitched("Second") }]);
  await run(projectId, "pitch", { round: 2, writers: [] });
  const [second] = await agents.requests();
  assert.match(second?.prompt ?? "", /Lines they kept from earlier rounds[\s\S]*going round[\s\S]*passed on[\s\S]*Claude's/);
});

it("lets an idea that is a whole film decide its length, and gives nobody an angle on it", async () => {
  const projectId = await newProject();
  const asks = async (type: string, input: object) => {
    await agents.play([...plays(council("Phones", { speaker: "Host", line: "Hello." })), { say: pitched("One") }]);
    const job = await run(projectId, type, input);
    assert.equal(job.status, "succeeded", job.error);
    return agents.requests();
  };
  const write = async (idea: string, more: object = {}) => {
    const film = await get(projectId, "project", projectId);
    await patch(film, { idea, ...more });
    return asks("pitch", { round: 1, writers: [] });
  };
  const isFree = ({ prompt }: { prompt: string }) => /They set no length, so their idea decides/.test(prompt) && !/at most \d+ words/.test(prompt);
  // The start of a film: angles help, and still nobody makes up a length.
  assert((await write("Two men argue about an umbrella.")).every((one) => /Your angle/.test(one.role) && isFree(one)));
  // He told it with people talking, or at length.
  const talked = await write("A host meets two friends.\nHost: where is the feed\nBruno: there is no feed\nPercy: we dont do that\n\nOver sound");
  assert(talked.every((one) => !/Your angle/.test(one.role) && isFree(one) && /dialogue they wrote themselves is 12 words, which is about 5 seconds/.test(one.prompt)));
  assert((await write("And then it rains on him again. ".repeat(20))).every(({ role }) => !/Your angle/.test(role)));
  // Both steps after it get the same length.
  const next = await asks("write", { from: "drafts", round: 1 });
  assert(next.length === 2 && next.every(isFree));
  // A length he set still counts, and what he passed on was his film too.
  await patch((await Snapshot.read(http, projectId)).list("pitch")[0]!, { status: "passed" });
  await patch(await get(projectId, "project", projectId), { targetFrames: 24 * 60 });
  const again = await asks("pitch", { round: 2, writers: [] });
  assert(again.every(({ prompt }) => /About 60 seconds\. Everything spoken together is at most 125 words/.test(prompt) && /It is still their film/.test(prompt)));
});

it("fails a round only when nobody could write", async () => {
  const projectId = await newProject();
  await agents.play([{ fail: "not logged in" }]);
  const job = await run(projectId, "pitch", { round: 1, writers: [] });
  assert.equal(job.status, "failed");
  assert.match(job.error ?? "", /Claude isn't signed in.*Codex isn't signed in.*Antigravity isn't signed in/);
});

const look = (name: string, isReal = false) => ({ name, look: `${name} is forty, with a red scarf.`, clothes: "A gray suit.", isReal });
const seen = (...who: string[]) => ({ place: "", camera: "Close, at eye level.", who });

it("turns a pitch into scenes in one step, with his lines word for word", async () => {
  const projectId = await newProject();
  const line = (text: string, kept = false) => ({ id: newId(), speaker: "Man", text, kept });
  const base = { round: 1, writer: { vendor: "anthropic", model: "x" }, premise: "Lost.", why: "", status: "ready" } as const;
  const picked = await make(projectId, "pitch", { ...base, title: "Bus", lines: [line("Where is it?")] });
  const other = await make(projectId, "pitch", { ...base, title: "Rain", lines: [line("Its  going round —  “slowly”.", true)] });
  const old = await make(projectId, "scene", scene("a0", "Old kitchen"));
  await make(projectId, "beat", beat(old.id, "a0", "Old words"));
  const beats = [{ kept: "", speaker: "Man", line: "Where is it?", action: "", pause: 0, seconds: 0 }, { kept: "K1", speaker: "Man", line: "It is going round slowly", action: "", pause: 0.5, seconds: 0 }, { kept: "", speaker: "", line: "", action: "A bus.", pause: 0, seconds: 2 }];
  const answer = (all: object[]) => ({ filmLook: "Plain daylight.", places: [], looks: [look("Man")], scenes: [{ title: "Kitchen", action: "Morning.", sound: "", place: "", camera: "Wide, from the door.", who: ["Man"], beats: all }] });
  // The first try loses his line, and is sent back.
  await agents.play([{ say: answer(beats.toSpliced(1, 1)), once: true }, { when: "K1 missing", say: answer(beats) }]);
  const job = await run(projectId, "write", { pitchId: picked.id, keptLineIds: [other.data.lines[0]?.id] });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal(job.result?.replaced, 1);
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(now.scenes.map(({ data }) => data.title), ["Kitchen"]);
  const written = now.beatsOf(now.scenes[0]!.id).map(({ data }) => data);
  assert.deepEqual(written.map(({ line: text }) => text), ["Where is it?", "Its  going round —  “slowly”.", ""]);
  assert.equal(written[1]?.gapFrames, 12);
  assert.deepEqual(written[2]?.advance, { type: "frames", frames: 48 });
  assert.equal(now.get("pitch", picked.id)?.data.status, "picked");
  assert.equal(now.project.data.stage, "writing");
  assert.equal(now.project.data.title, "Bus", "A film nobody named takes its pitch's title.");
  assert.equal(now.scenes[0]?.updatedBy.name, "The writers");
  // Its first shot is over all of it, as long as its lines, and says nothing twice.
  const [first] = now.list("shot");
  assert.deepEqual(job.result?.shotIds, [first?.id]);
  assert.deepEqual([first?.data.camera, first?.data.prompt, first?.data.beatIds], ["Wide, from the door.", "", now.beatsOf(now.scenes[0]!.id).map(({ id }) => id)]);
  assert.equal(first?.data.frames, now.film.beats.reduce((sum, { frames }) => sum + frames, 0));

  // One undo brings the old script back.
  const [last] = await (await fetch(`${api}/api/entities/${now.scenes[0]!.id}/history`)).json();
  await owner(`/api/changes/${last.changeId}/revert`, { id: newId() });
  const back = await Snapshot.read(http, projectId);
  assert.deepEqual(back.scenes.map(({ data }) => data.title), ["Old kitchen"]);
  assert.equal(back.beatsOf(old.id)[0]?.data.line, "Old words");
});

it("breaks his own script into scenes and leaves every word he wrote as it was", async () => {
  const projectId = await newProject();
  await patch(await get(projectId, "project", projectId), { idea: "Something else entirely.", title: "An umbrella" });
  const old = await make(projectId, "scene", scene("a0", ""));
  const typed = "Okay so the host is wrapping up, and she says: “And wait until you meet our next two guests.”\n\nHost: so how  does it work\nPercy: ya we dont do that\npercy: says something high-brow\n\nCut to the slide.";
  await make(projectId, "beat", { ...beat(old.id, "a0", typed), speaker: undefined } as DataOf<"beat">);
  // Typed on a line of its own, where nothing else says who Percy is.
  await make(projectId, "beat", { ...beat(old.id, "a1", "percy: ya we dont do that either"), speaker: undefined } as DataOf<"beat">);
  const one = (row: string, use: string, more: object = {}) => ({ row, use, speaker: "", line: "", action: "", pause: 0, seconds: 0, ...more });
  const answer = (last: object[]) => ({ title: "No Feed", filmLook: "Plain daylight.", places: [], looks: [look("Host", true), look("Percy")], scenes: [
    { title: "Welcome", action: "The host at her desk.", sound: "", ...seen("Host"), rows: ["R1"], beats: [one("R2", "say", { speaker: "Host" })] },
    { title: "The couch", action: "", sound: "", ...seen("Percy"), rows: ["R6"], beats: [one("R3", "say", { line: "So, how does it work?" }), ...last, one("R7", "do", { speaker: "Percy", line: "Ya, we don’t do that either." })] },
  ] });
  const high = one("R5", "do", { speaker: "Percy", line: "The self is a feed." });
  // The first try drops a line of his, and is sent back.
  await agents.play([{ say: answer([high]), once: true }, { when: "R4 missing", say: answer([one("R4", "say"), { ...high, speaker: "Percy (off)" }]) }]);
  const job = await run(projectId, "write", { from: "script" });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal(job.result?.replaced, 1);
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(now.scenes.map(({ id, data }) => [data.title, ...now.beatsOf(id).map(({ data: { speaker, line, action } }) => [speaker, line, action])]), [
    ["Welcome", ["Host", "And wait until you meet our next two guests.", ""]],
    ["The couch", ["Host", "so how  does it work", ""], ["Percy", "ya we dont do that", ""], ["Percy (off)", "The self is a feed.", "Percy: says something high-brow"], ["Percy", "ya we dont do that either", ""]],
  ]);
  assert.equal((job.result?.shotIds as string[]).length, 2, "His own script gets cameras too.");
  assert.deepEqual(now.list("character").map(({ data }) => [data.name, data.likeness]).sort(), [["Host", "parodyPending"], ["Percy", "fictional"]]);
  assert(now.list("beat").filter(({ data }) => data.speaker).every(({ data }) => now.has(data.characterId ?? "")), "Every line knows who says it, also “Percy (off)”.");
  assert.match((await agents.requests())[0]?.prompt ?? "", /# What they first wrote\n\nOnly to learn who the people are\.[^#]*Something else entirely\./);
  assert.equal(now.project.data.title, "No Feed", "Nobody typed the old title, whatever the idea says by now.");

  const [last] = await (await fetch(`${api}/api/entities/${now.scenes[0]!.id}/history`)).json();
  await owner(`/api/changes/${last.changeId}/revert`, { id: newId() });
  const back = await Snapshot.read(http, projectId);
  assert.equal(back.beatsOf(old.id)[0]?.data.line, typed, "One undo brings his page back.");
});

it("keeps the clicks, pauses and wordless lines of a talk he breaks into scenes", async () => {
  const projectId = await newProject();
  await patch(await get(projectId, "project", projectId), { type: "presentation" });
  const old = await make(projectId, "scene", scene("a0", ""));
  const cue = { type: "cue", label: "Go" } as const;
  const said: Partial<DataOf<"beat">>[] = [
    { line: "One.", advance: { type: "auto" }, gapFrames: 7 }, { line: "He waves.", speaker: undefined, advance: cue },
    { line: "...", advance: cue, gesture: "Shrugs" }, { line: "🎉", speaker: "On screen", advance: { type: "frames", frames: 31 } },
  ];
  for (const [index, more] of said.entries()) await make(projectId, "beat", { ...beat(old.id, `a${index}`, ""), ...more } as DataOf<"beat">);
  const one = (row: string, use = "say") => ({ row, use, speaker: "", line: "", action: "", pause: 0, seconds: 0 });
  const answer = (...beats: object[]) => ({ title: "Talk", filmLook: "Plain daylight.", places: [], looks: [look("Man")], scenes: [{ title: "All", action: "", sound: "", ...seen("Man"), rows: ["R2"], beats }] });
  await agents.play([{ say: answer(one("R1")), once: true }, { when: "R3, R4 missing", say: answer(one("R1"), one("R3"), one("R4"), { ...one("", "none"), speaker: "Man", line: "Thanks." }) }]);
  const job = await run(projectId, "write", { from: "script" });
  assert.equal(job.status, "succeeded", job.error);
  assert.deepEqual(job.result?.shotIds, [], "A talk shows its headings, so there is nothing to film.");
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(now.beatsOf(now.scenes[0]!.id).map(({ data: { line, advance, gapFrames, gesture } }) => [line, advance, gapFrames, gesture]), [
    // The line after it became the scene's picture, and its click stays.
    ["One.", cue, 7, undefined], ["...", cue, 0, "Shrugs"], ["🎉", { type: "frames", frames: 31 }, 0, undefined], ["Thanks.", { type: "cue" }, 0, undefined],
  ]);
});

const SPOKEN = "A phone app where you talk to a real person. Percy sits down and says “ya we dont  do that, we just talk”. The host says “so what you're telling me is it's a phone”. Then nobody says anything.";
const HIS = ["ya we dont  do that, we just talk", "so what you're telling me is it's a phone"];
type Part = { row?: string; speaker?: string; line?: string; action?: string };
const said = ({ row = "", speaker = "", line = "", action = "" }: Part) => ({ row, use: row ? "say" : "none", speaker, line, action, pause: 0, seconds: line || row ? 0 : 1 });
const council = (title: string, ...parts: Part[]) => ({
  title, filmLook: "Plain daylight.", places: [], looks: [look("Host"), look("Percy"), look("Gail")], scenes: [
    { title: "The post", action: "A phone on a table shows a post.", sound: "", rows: [], place: "", camera: "Close, from above.", who: [], beats: [said({ speaker: "On screen", line: "So close." })] },
    { title: "The couch", action: "Two chairs and a desk.", sound: "", rows: [], place: "", camera: "Medium two-shot, at eye level.", who: ["Host", "Gail"], beats: parts.map(said) },
    { title: "Card", action: "", sound: "", rows: [], place: "", camera: "", who: [], beats: [said({ speaker: "On screen", line: "Dovetail" })] },
  ],
});
type Looks = readonly { name: string; look: string; clothes: string; isReal: boolean }[];
/** Everybody in the script who has a look here, as somebody nobody has to choose. */
const newcomers = ({ scenes, looks }: { scenes: readonly object[]; looks: readonly object[] }) => (looks as Looks).filter(({ name }) => JSON.stringify(scenes).includes(`"speaker":"${name}"`))
  .map(({ name, isReal, look: words, clothes }) => ({ name, role: "minor", isReal, who: "", talks: "", versions: [{ look: words, clothes }] }));
/**
 * The same film as the two answers that it takes: the script, and where its scenes are. Each scene is a part here.
 * Every row of the idea counts as played in the second one.
 */
const plays = (film: Omit<ReturnType<typeof council>, "places" | "looks"> & { places: readonly object[]; looks: readonly object[] }, tool: "claude" | "codex" | "agy" = "claude") => {
  const { title, scenes, ...pictures } = film;
  const parts = scenes.map(({ title: name, beats }, index) => ({
    name, rows: index === 1 ? Array.from({ length: 9 }, (_, row) => `R${row + 1}`) : [], what: `${name}.`, isOpen: false,
    lines: beats.map(({ row, use, speaker, line, action }) => (use === "say" ? { take: row, does: "", speaker, text: "", action } : { take: "", does: row, speaker, text: line, action })),
  }));
  let last = 0;
  const cut = scenes.map(({ rows: _, beats, ...scene }) => ({ ...scene, lines: beats.map(({ pause, seconds }) => ({ line: `L${(last += 1)}`, action: "", pause, seconds })) }));
  return [
    { tool, when: "# The takes", say: { title, premise: "Two people talk.", outline: parts.map(({ name }) => name), parts, others: [] as object[], people: [] as object[], cast: [] as object[], left: [], made: "All of it is yours." } },
    { tool, when: "# The script, part by part", say: { ...pictures, scenes: cut } },
    { tool, when: "# The finished script", say: { people: newcomers(film) } },
  ] as const;
};
const R2: Part = { row: "R2", speaker: "Percy" };
const R4: Part = { row: "R4", speaker: "Host" };
async function drafted(count: number, idea = SPOKEN): Promise<string> {
  const projectId = await newProject();
  await patch(await get(projectId, "project", projectId), { idea });
  for (let index = 0; index < count; index++) {
    await make(projectId, "pitch", { round: 1, writer: { vendor: "anthropic", model: "x" }, title: `Draft ${index}`, premise: "Two people talk.", why: "", status: "ready", lines: [{ id: newId(), speaker: "Gail", text: `Hello ${index}.`, kept: false }] });
  }
  return projectId;
}
/** Everything the council wrote, scene by scene. */
const linesIn = (now: Snapshot) => now.scenes.flatMap(({ id }) => now.beatsOf(id).map(({ data }) => data.line));

for (const count of [1, 2, 3]) {
  it(`makes one script from ${count} of three drafts, with his lines in it and whose words each one has`, async () => {
    const projectId = await drafted(count);
    const gail = await make(projectId, "character", { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
    await make(projectId, "pitch", { round: 1, writer: { vendor: "google", model: "x" }, title: "Late", premise: "", why: "", status: "writing", lines: [] });
    const film = council("Phones", R2, { action: "Nobody moves." }, { ...R4, action: "Nobody says anything." });
    const [script, plain] = plays(film);
    // The camera is somewhere else than the script thought. What is said has no way to change.
    const cut = { ...plain, say: { ...plain.say, scenes: plain.say.scenes.map((scene) => ({ ...scene, lines: scene.lines.map((one) => ({ ...one, action: { L3: "Nobody blinks at the lens.", L4: "Somebody hums." }[one.line] ?? "" })) })) } };
    await agents.play([
      // The first try forgets what he wrote last, and is sent back.
      { ...script, when: "R5 is in no part's `rows` and not in `left`" },
      { ...script, say: { ...script.say, parts: script.say.parts.map((one) => ({ ...one, rows: one.rows.filter((row) => row !== "R5") })) } },
      // And the first cut loses a line. Two small parts in one scene are fine.
      { ...cut, when: "used: L3 missing\n" },
      { ...cut, say: { ...cut.say, scenes: [{ ...cut.say.scenes[0]!, lines: ["L1", "L2"].map((line) => ({ line, action: "", pause: 0, seconds: 0 })) }, { ...cut.say.scenes[2]!, lines: ["L4", "L5"].map((line) => ({ line, action: "", pause: 0, seconds: 0 })) }] } },
      { fail: "Nobody asked for this one." },
    ]);
    const job = await run(projectId, "write", { from: "drafts", round: 1 });
    assert.equal(job.status, "succeeded", job.error);
    const now = await Snapshot.read(http, projectId);
    assert.deepEqual(linesIn(now), ["So close.", HIS[0], "", HIS[1], "Dovetail"]);
    assert.equal(now.project.data.title, "Phones");
    assert(now.list("pitch").every(({ data }) => data.status !== "picked"), "The drafts stay as they were.");
    // Words on a phone are a picture and a card is not. 
    const shots = now.scenes.map((one) => now.list("shot").find(({ data }) => data.sceneId === one.id));
    const [post, shot, card] = shots;
    assert.deepEqual([job.result?.shotIds, card], [[post?.id, shot?.id], undefined]);
    // Gail has a page already. The host gets one in this film, and Percy is only heard.
    const by = (name: string) => now.list("character").filter(({ data }) => data.name === name);
    const [host, percy] = [by("Host")[0], by("Percy")[0]];
    assert.deepEqual([by("Gail").length, host?.projectId, host?.data.wardrobe, host?.data.likeness], [1, projectId, "A gray suit.", "fictional"]);
    assert.deepEqual([shot?.data.characterIds, shot?.data.leftOutIds], [[host?.id, gail.id], [percy?.id]]);
    const asked = await agents.requests();
    assert.equal((asked[0]?.prompt.match(/^## Take/gm) ?? []).length, count);
    assert.equal(asked.length, 4);
    // Named before, or a model takes them for known and writes every scene twice. Gail has a page.
    assert.match(asked.at(-1)!.prompt, /# Who has no look yet, so `looks` has them\n\n- Percy\n- Host\n\n/);
    assert.deepEqual(now.beatsOf(now.scenes[1]!.id).map(({ data }) => data.action), ["", "Nobody blinks at the lens.", "Nobody says anything."], "A writer's action may change, and what he wrote in his idea stays.");
    // Every line in a scene knows which one of the script it is, and whose words that has.
    const made = now.get("pitch", String(job.result?.pitchId))!;
    assert.deepEqual([made.data.status, made.data.madeFrom, job.result?.wroteBy], ["ready", [], "anthropic"]);
    const lines = now.scenes.flatMap(({ id }) => now.beatsOf(id)).map(({ data }) => made.data.lines.find((line) => data.from?.pitchId === made.id && line.id === data.from.lineId));
    assert.deepEqual(lines.map((line) => line?.from), ["editor", "owner", "editor", "owner", "editor"]);
    assert.deepEqual(lines.map((line) => made.data.parts?.find(({ id }) => id === line?.part)?.name), ["The post", "The couch", "The couch", "The couch", "Card"]);
  });
}

it("shows each scene of a cut once it is decided, and keeps what he saw when the cut is mended", async () => {
  const projectId = await drafted(1);
  await agents.play([...plays(council("Talk", { row: "R2", speaker: "Percy" }, { row: "R4", speaker: "Host" })), { fail: "usage limit reached" }]);
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1, run: newId() })).status, "succeeded");
  const now = await Snapshot.read(http, projectId);
  const made = now.list("pitch").find(({ data }) => data.madeFrom)!;
  assert.equal(made.data.status, "ready");
  assert.deepEqual(made.data.scenes?.map(({ title }) => title), now.scenes.map(({ data }) => data.title));
  assert.deepEqual(made.data.scenes?.map(({ lines }) => lines), now.scenes.map(({ id }) => now.beatsOf(id).map(({ data }) => data.from?.lineId)));

  const lines = Array.from({ length: 12 }, (_, index) => ({ id: `l${index + 1}`, text: "Hm.", kept: false }));
  const reader = new CutReader({ ...made, data: { ...made.data, lines, scenes: [] } });
  const scene = (title: string, ...marks: string[]) => ({ title, camera: "Wide.", lines: marks.map((line) => ({ line })) });
  const seen = (...scenes: unknown[]) => reader.read({ filmLook: "", scenes })?.scenes.map(({ title, lines: ids, again }) => `${title}: ${ids.join()}${again ? " again" : ""}`);
  assert.equal(seen(scene("One", "L1")), undefined, "It may still get to L12.");
  assert.deepEqual(seen(scene("One", "L12"), { title: "Tw" }), ["One: l12"]);
  assert.equal(seen(scene("One", "L12"), { title: "Two" }), undefined, "Nothing new, so nothing is written.");
  assert.deepEqual(seen(scene("One", "L1", "L2"), scene("Two", "L3"), scene("Three", "L4", "L5"), {}), ["One: l1,l2", "Two: l3", "Three: l4,l5"]);
  // It starts over, and nothing goes away before something else has its lines.
  assert.deepEqual(seen(), ["One: l1,l2 again", "Two: l3 again", "Three: l4,l5 again"]);
  assert.deepEqual(seen(scene("One", "L1", "L2"), scene("Both", "L3", "L4"), {}), ["One: l1,l2", "Both: l3,l4", "Three: l5 again"]);
  // An answer that the check sent back was whole, so its last scene counts too.
  reader.goOver({ scenes: [scene("One", "L1"), scene("Two", "L2")] } as never);
  assert.deepEqual(seen(), ["One: l1 again", "Two: l2 again"]);
});

it("fits new people to what the film looks like, and writes that down only when nobody has", async () => {
  const host = (filmLook: string) => ({ ...council("Talk", { row: "R2", speaker: "Percy" }, { row: "R4", speaker: "Host" }), filmLook });
  const others = { fail: "usage limit reached" };
  const projectId = await drafted(1);
  await agents.play([...plays(host(" Shot at night, green light. ")), others]);
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1 })).status, "succeeded");
  assert.equal((await get(projectId, "project", projectId)).data.look, "Shot at night, green light.");
  assert.doesNotMatch((await agents.requests())[0]?.prompt ?? "", /# What everything in the film looks like/);

  // His own words stay, and the next writers get them.
  await patch(await get(projectId, "project", projectId), { look: "Black and white." });
  await agents.play([...plays(host("Something else.")), others]);
  await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal((await get(projectId, "project", projectId)).data.look, "Black and white.");
  assert.match((await agents.requests())[0]?.prompt ?? "", /# What everything in the film looks like\n\nBlack and white\./);

  // The product's look counts first, for his own script too, and the film keeps none of its own.
  const brandId = newId();
  const kit: DataOf<"brand"> = { name: "Whistle", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", look: "Felt puppets on small sets.", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
  await change([{ op: "create", kind: "brand", id: brandId, projectId: null, data: kit }]);
  const felt = await drafted(0, "Host: hello\nPercy: hi\nHost: bye");
  await patch(await get(felt, "project", felt), { brandId });
  await agents.play([{ say: { ...council("Felt", { row: "R1" }, { row: "R2" }, { row: "R3" }), filmLook: "Something else." } }]);
  const job = await run(felt, "write", { from: "idea" });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal((await get(felt, "project", felt)).data.look, undefined);
  assert.match((await agents.requests())[0]?.prompt ?? "", /looks like\n\nFelt puppets on small sets\./);
});

it("names every place once, keeps the ones he has, and lets go of those nobody needs", async () => {
  const projectId = await drafted(1);
  const others = { fail: "usage limit reached" };
  const inPlaces = (where: [string, string], ...places: string[]) => {
    const one = { ...council("Set", R2, R4), places: places.map((name) => ({ name, look: `${name}, with a brass lamp.`, seating: "" })) };
    one.scenes[0]!.place = where[0];
    one.scenes[1]!.place = where[1];
    return one;
  };
  await agents.play([{ ...plays(inPlaces(["late-night set", "Backstage"], "Late-night set", "Backstage", "Nowhere"))[1], when: "“Backstage” is missing from `places`" }, ...plays(inPlaces(["Late-night set", "Backstage"], "Late-night set")), others]);
  const job = await run(projectId, "write", { from: "drafts", round: 1, run: "a" });
  assert.equal(job.status, "succeeded", job.error);
  const now = await Snapshot.read(http, projectId);
  const sets = () => Snapshot.read(http, projectId).then((one) => one.list("set").filter((set) => set.projectId === projectId));
  const named = (all: EntityOf<"set">[], name: string) => all.find(({ data }) => data.name === name)!;
  const [first] = [await sets()];
  assert.deepEqual(first.map(({ data }) => [data.name, data.category, data.description]).sort(), [["Backstage", "location", "Backstage, with a brass lamp."], ["Late-night set", "location", "Late-night set, with a brass lamp."]]);
  assert.deepEqual(now.scenes.map(({ data }) => data.setId), [named(first, "Late-night set").id, named(first, "Backstage").id, undefined], "A card is nowhere.");

  // He painted the set. The next script is told so and uses it, and backstage goes with the old one.
  await patch(named(first, "Late-night set"), { description: "All green." });
  await agents.play([...plays(inPlaces(["Late-night set", "Late-night set"], "Late-night set")), others]);
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1, run: "b" })).result?.replaced, 3);
  assert.deepEqual((await sets()).map(({ id, data }) => [id, data.description]), [[named(first, "Late-night set").id, "All green."]]);
  assert.match((await agents.requests())[0]?.prompt ?? "", /# The places you may use\n\n(- .*\n)?- Late-night set\. All green\./);
  assert((await Snapshot.read(http, projectId)).scenes.slice(0, 2).every(({ data }) => data.setId === named(first, "Late-night set").id));
});

it("tells every writer what the product is, what is funny about it and what it sounds like", async () => {
  const brandId = newId();
  const path = join(folder, "send.mp3");
  await writeFile(path, "a sound");
  const sound = await new Files(http, new FileCache(join(folder, "sounds"))).upload(path, { name: "App send sound (“over”).mp3", mime: "audio/mpeg", workspace: "studio", projectId: null, rights: "cleared" } as NewAsset);
  const kit: DataOf<"brand"> = { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", humor: "Straight faces only.", product: "An app on a phone.", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [sound] };
  await change([{ op: "create", kind: "brand", id: brandId, projectId: null, data: kit }]);
  const projectId = await newProject();
  await patch(await get(projectId, "project", projectId), { brandId });
  await agents.play([...plays(council("Phones", { speaker: "Host", line: "Hello." })), { say: pitched("One") }]);
  await run(projectId, "pitch", { round: 1, writers: [] });
  await run(projectId, "write", { from: "drafts", round: 1 });
  const asked = await agents.requests();
  // Three writers, then the editor, and whoever cuts it into scenes.
  assert.equal(asked.length, 5);
  for (const { prompt } of asked) assert.match(prompt, /never anything else, whatever its name sounds like:\nAn app on a phone\.\n[^]*Straight faces only\.[^]*Its sounds, by name: App send sound \(“over”\)\n/);
});

it("says once who sits where, and never over what he said about it", async () => {
  const projectId = await drafted(1);
  const seated = (seating: string, look = "Two armchairs.") => {
    const one = { ...council("Set", R2, R4), places: [{ name: "Late-night set", look, seating }] };
    for (const each of one.scenes.slice(0, 2)) each.place = "Late-night set";
    return one;
  };
  const write = async (seating: string, round: string, look?: string) => {
    await agents.play([...plays(seated(seating, look)), { fail: "usage limit reached" }]);
    assert.equal((await run(projectId, "write", { from: "drafts", round: 1, run: round })).status, "succeeded");
    return (await Snapshot.read(http, projectId)).list("set").filter((one) => one.projectId === projectId);
  };
  const [first] = await write("Percy on the left.", "a");
  assert.deepEqual([first?.data.seating, first?.data.description], ["Percy on the left.", "Two armchairs."]);
  assert(!(await Snapshot.read(http, projectId)).list("beat").some(({ data }) => data.line.includes("on the left")), "It is in nobody's lines.");
  // Another script has other people in the same place, and only says who sits where.
  const [second, ...more] = await write("Percy on the right.", "b", "");
  assert.deepEqual([second?.id, second?.data.seating, second?.data.description, more], [first?.id, "Percy on the right.", "Two armchairs.", []]);
  await patch(second!, { seating: "Percy on the desk." });
  const [third] = await write("Percy on the left.", "c", "");
  assert.equal(third?.data.seating, "Percy on the desk.");
  // Emptying it is an edit like any other. What he says about the room isn't one about the seats.
  await patch(third!, { seating: null });
  assert.equal((await write("Percy on the left.", "d", ""))[0]?.data.seating, undefined);
  const other = await make(projectId, "set", { name: "Backstage", category: "location", description: "Ropes.", notes: "", referenceAssetIds: [] });
  await patch(other, { description: "Ropes and sand." });
  const one = seated("Percy on the left.", "");
  one.places = [{ name: "Backstage", look: "", seating: "Percy by the ropes." }];
  for (const each of one.scenes.slice(0, 2)) each.place = "Backstage";
  await agents.play([...plays(one), { fail: "usage limit reached" }]);
  await run(projectId, "write", { from: "drafts", round: 1, run: "e" });
  assert.equal((await get(projectId, "set", other.id)).data.seating, "Percy by the ropes.");
});

it("gives everybody a look once, holds a real person for his word, and never reads a direction out", async () => {
  const projectId = await drafted(1, "So a host talks to a famous billionaire.\n\nHost: how does it work\nPercy: says something nobody understands\nHost: blinks\nPercy: ya no");
  const answer = (...looks: object[]) => ({ ...council("Talk", { row: "R2", speaker: "Host" }, { speaker: "Billionaire", line: "I got carried away." }), looks });
  const script = (...looks: object[]) => {
    const one = answer(...looks);
    one.scenes[1]!.who = ["Host", "Billionaire", "Percy"];
    one.scenes[1]!.beats.push({ ...said({ row: "R3", speaker: "Percy", line: "The self is a feed." }), use: "do" }, { ...said({ row: "R4", speaker: "Host", action: "Blinks." }), use: "do" }, said({ row: "R5", speaker: "Percy" }), said({ speaker: "Intern", line: "Coffee?" }));
    return one;
  };
  const others = { fail: "usage limit reached" };
  await agents.play([{ ...plays(script(look("Host"), look("Percy"), look("Intern"), look("Billionaire", true), look("Nobody")))[1], when: "“Percy”, “Intern” are not in the cast" }, ...plays(script(look("Host"), look("Billionaire", true))), others]);
  const job = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(job.status, "succeeded", job.error);
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(now.beatsOf(now.scenes[1]!.id).map(({ data: { speaker, line, action } }) => [speaker, line, action]), [
    ["Host", "how does it work", ""], ["Billionaire", "I got carried away.", ""], ["Percy", "The self is a feed.", ""], ["Host", "", "Blinks."], ["Percy", "ya no", ""], ["Intern", "Coffee?", ""],
  ]);
  const people = now.list("character").map(({ data }) => [data.name, data.likeness]).sort();
  assert.deepEqual(people, [["Billionaire", "parodyPending"], ["Host", "fictional"], ["Intern", "fictional"], ["Percy", "fictional"]]);
  assert.equal(now.list("shot").find(({ data }) => data.sceneId === now.scenes[1]!.id)?.data.characterIds.length, 3, "The intern is only heard.");

  // The next script keeps the host he changed, and drops only whom nobody touched and nobody needs.
  const host = now.list("character").find(({ data }) => data.name === "Host")!;
  await patch(host, { description: "Sixty, silver bob." });
  await agents.play([...plays({ ...council("Short", { row: "R2", speaker: "Host" }, { row: "R3", speaker: "Host" }, { row: "R4", speaker: "Host" }, { row: "R5", speaker: "Host" }), looks: [look("Host"), look("Gail")] }), others]);
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1 })).result?.replaced, 3);
  const later = await Snapshot.read(http, projectId);
  assert.deepEqual(later.list("character").map(({ data }) => [data.name, data.description]).sort(), [["Billionaire", "Billionaire is forty, with a red scarf."], ["Gail", "Gail is forty, with a red scarf."], ["Host", "Sixty, silver bob."], ["Percy", "Percy is forty, with a red scarf."]]);
});

it("gives the closing words a scene of their own, so the brand's ending comes", async () => {
  const projectId = await drafted(1, "Grandma keeps a boat.");
  const brandId = newId();
  const kit: DataOf<"brand"> = { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], outro: { text: "Love you. Can't talk." } };
  await change([{ op: "create", kind: "brand", id: brandId, projectId: null, data: kit }]);
  await patch(await get(projectId, "project", projectId), { brandId });
  const film = council("Boat", { speaker: "Host", line: "I still have your boat." }, { speaker: "On screen", line: "Love you. Can't talk." }, { speaker: "On screen", line: "Whistle-Stop" });
  await agents.play(plays({ ...film, scenes: film.scenes.slice(0, 2) }).map((one) => ({ ...one })));
  const job = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(job.status, "succeeded", job.error);
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(now.scenes.map(({ id }) => now.beatsOf(id).map(({ data }) => data.line)), [["So close."], ["I still have your boat."], ["Love you. Can't talk.", "Whistle-Stop"]]);
  assert.deepEqual(now.film.scenes.map(({ bookend }) => bookend), [undefined, undefined, { text: "Love you. Can't talk." }]);
  assert(now.list("beat").every(({ data }) => data.from?.lineId), "Every line still knows which one of the script it is.");
});

it("lets another writer make the script when Claude can't, and says so when nobody can", async () => {
  const projectId = await drafted(2);
  await agents.play([{ tool: "claude", fail: "usage limit reached" }, ...plays(council("Codex's", R2, R4), "codex")]);
  const job = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.deepEqual([job.status, job.result?.wroteBy], ["succeeded", "openai"], job.error);
  assert.deepEqual((await Snapshot.read(http, projectId)).list("pitch").filter(({ data }) => data.madeFrom).map(({ data }) => data.writer.vendor), ["openai"]);

  const other = await drafted(1);
  await agents.play([{ fail: "usage limit reached" }]);
  const failed = await run(other, "write", { from: "drafts", round: 1 });
  assert.equal(failed.status, "failed");
  assert.match(failed.error ?? "", /Claude has used up.*Codex has used up.*Antigravity/);
  assert.match((await run(other, "write", { from: "drafts", round: 2 })).error ?? "", /None of the writers finished a draft/);
});

it("saves the really different ways of a part, so that one can be swapped in with nothing lost and nothing twice", async () => {
  const idea = "Host: where is the feed\nBruno: there is no feed\nHost: how do you brag\nPercy: says something high-brow\nPercy: social media bad\n\nHost walks out and mutters\n\nbell sound";
  const projectId = await drafted(0, idea);
  type Told = [row: string, speaker: string, text: string, action?: string];
  const draft = async (vendor: string, ...parts: { name: string; rows: string[]; approach?: string; lines: Told[] }[]) => {
    const made = parts.map(({ lines, ...one }) => ({ ...one, id: newId(), what: `${one.name}.`, said: lines }));
    const lines = made.flatMap(({ id, said }) => said.map(([row, speaker, text, action]) => ({ id: newId(), text, kept: false, part: id, ...(speaker && { speaker }), ...(row && { row }), ...(action && { action }) })));
    return make(projectId, "pitch", { round: 1, writer: { vendor, model: "x" }, title: vendor, premise: "", why: "", status: "ready", lines, parts: made.map(({ said: _, ...one }) => one) });
  };
  const lecture = (text: string): Told => ["R4", "Percy", text];
  // One has it all in one part, the other cuts it finer and brings an ending of its own.
  const wide = await draft("google", { name: "All of it", rows: ["R1", "R2", "R3", "R4", "R5"], lines: [["R1", "Host", "Where's the feed?"], ["R2", "Bruno", "No feed."], ["R3", "Host", "How do you brag?"], lecture("An algorithmic panopticon of envy and other very long words."), ["", "Host", "", "Blinks."], ["R5", "Percy", "Social media bad."]] }, { name: "Exit", rows: ["R6", "R7"], lines: [["R6", "Host", "A guy with a rocket."], ["R7", "", "", "A bell rings."]] });
  const fine = await draft("openai", { name: "Feed", rows: ["R1", "R2"], lines: [["R1", "Host", "Feed?"], ["R2", "Bruno", "None."]] }, { name: "Lecture", rows: ["R4", "R5"], lines: [lecture("The dyad is a triad."), ["R5", "Percy", "Bad."]] }, { name: "Exit", rows: ["R6"], approach: "She films it", lines: [["R6", "Host", "Get me leaving."]] }, { name: "Check-in", rows: [], lines: [["", "Percy", "Hey bro."]] });
  const line = (take: string, more: object = {}) => ({ take, does: "", speaker: "", text: "", action: "", ...more });
  const part = (name: string, rows: string[], isOpen: boolean, ...lines: object[]) => ({ name, rows, what: `${name}.`, isOpen, lines });
  // Which one is A can't be known here, so the editor names both. A mark that isn't there means nothing.
  const ways = ["A", "B"].flatMap((take) => [{ part: 3, take: `${take}4.1`, place: "after", idea: "He checks in" }, { part: 3, take: `${take}2`, place: "after", idea: "Told again" }, { part: 2, take: `${take}3`, place: "instead", idea: "She leaves" }]);
  const say = { title: "Feed", premise: "", outline: ["Feed", "Lecture", "Exit"], others: ways, people: [], cast: [], left: [{ row: "R7", why: "Nobody rings." }], made: "", parts: [
    part("Feed", ["R1", "R2"], false, line("R1"), line("R2")),
    part("Lecture", ["R3", "R4", "R5"], false, line("R3"), line("", { action: "Leans in." }), line("", { does: "R4", speaker: "Percy", text: "My own long words." }), line("R5")),
    part("Exit", ["R6"], true, line("", { speaker: "Host", text: "Unbelievable." })),
  ] };
  const cutInto = (...all: string[][]) => ({ filmLook: "", looks: [look("Host"), look("Bruno"), look("Percy")], places: [], scenes: all.map((lines, index) => ({ title: `Scene ${index}`, action: "", sound: "", ...seen("Host"), lines: lines.map((one) => ({ line: one, action: "", pause: 0, seconds: 0 })) })) });
  const pictures = { when: "# The other ways", say: { ways: ["W1", "W2"].map((way) => ({ way, action: "Percy, close.", camera: "Close." })) } };
  const cut = cutInto(["L1", "L2"], ["L3", "L4"], ["L5"], ["L6"], ["L7"]);
  await agents.play([pictures, { when: "R7 is in no part's `rows`", say }, { when: "# The takes", say: { ...say, left: [] } }, { when: "“Scene 0” has lines of another part than the one that has other ways; L3, L4 belong in one scene", say: cut }, { when: "# The script, part by part", say: cutInto(["L1", "L2", "L3"], ["L4", "L5"], ["L6"], ["L7"]) }]);
  const job = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(job.status, "succeeded", job.error);
  const film = await Snapshot.read(http, projectId);
  const { data } = film.get("pitch", String(job.result?.pitchId))!;
  const [feed, clever, exit] = data.parts!.map(({ others = [] }) => others.map(({ from, place, idea: what, lines }) => [from, place, what, lines.map(({ text, action }) => text || action)]));
  assert.deepEqual(feed, [], "Other words for the same thing are no other way.");
  // He left it open, so both are there, each with exactly these rows: one without those of another part, and one with the row it lacked and what comes with it.
  assert.deepEqual(clever!.toSorted(), [
    [fine.id, "instead", "“The dyad is a triad.”", ["how do you brag", "Leans in.", "The dyad is a triad.", "Bad."]],
    [wide.id, "instead", "“An algorithmic panopticon of envy and other very…”", ["How do you brag?", "An algorithmic panopticon of envy and other very long words.", "Blinks.", "Social media bad."]],
  ].toSorted());
  assert.deepEqual(exit!.map(([from, place, what, lines]) => [from === fine.id ? "fine" : "wide", place, what, lines]).toSorted(), [
    ["fine", "after", "He checks in", ["Hey bro."]], ["fine", "instead", "She films it", ["Get me leaving."]], ["wide", "instead", "Told again", ["A guy with a rocket."]],
  ], "What tells something of his can't come after it, or it would be told twice. And the bell that isn't in the script doesn't come back this way.");
  // Taken by its mark or typed over word for word, it is in the script and no other way.
  const typed = say.parts.map((one) => (one.name === "Lecture" ? { ...one, lines: [line("R3"), line("", { action: "Leans in." }), line("", { does: "R4", speaker: "Percy", text: "The dyad is a triad!" }), line("R5")] } : one));
  await agents.play([{ when: "# The takes", say: { ...say, parts: typed } }, { when: "# The script, part by part", say: cut }]);
  const next = await run(projectId, "write", { from: "drafts", round: 1 });
  const lectures = (await get(projectId, "pitch", String(next.result?.pitchId))).data.parts![1]!.others;
  assert.deepEqual(lectures?.map(({ from }) => from), [wide.id]);
  assert.deepEqual(data.left, [{ text: "bell sound", why: "Nobody rings." }]);
  // On the scenes: each has what is said for its own rows, and none where it is the same.
  const waysOn = film.scenes.map(({ data: { ways = [] } }) => ways.map(({ by, place, action, camera, lines }) => [by, place, action, camera, lines.map(({ text }) => text).filter(Boolean)]).toSorted());
  assert.deepEqual(waysOn, [
    [],
    [],
    [["google", "instead", "Percy, close.", "Close.", ["An algorithmic panopticon of envy and other very long words."]], ["openai", "instead", "Percy, close.", "Close.", ["The dyad is a triad."]]],
    [["openai", "instead", "", undefined, ["Bad."]]],
    [["google", "instead", "", undefined, ["A guy with a rocket."]], ["openai", "after", "", undefined, ["Hey bro."]], ["openai", "instead", "", undefined, ["Get me leaving."]]],
  ]);
  assert.deepEqual(film.scenes.map(({ data: { way } }) => way && [way.by, way.pitchId === job.result?.pitchId]), [undefined, undefined, ["editor", true], ["owner", true], ["editor", true]]);
  const known = new Set(data.parts!.flatMap(({ others = [] }) => others.flatMap(({ lines }) => lines.map(({ id }) => id))));
  assert(film.scenes.every(({ data: { ways = [] } }) => ways.every(({ lines }) => lines.every(({ id }) => known.has(id)))), "So whose words they are stays known when one is up.");
  const ids = [...data.lines, ...data.parts!.flatMap(({ others = [] }) => others.flatMap(({ lines }) => lines))].map(({ id }) => id);
  assert.equal(new Set(ids).size, ids.length, "Every line has an id of its own, so a scene can say which one it has.");
});

it("keeps the other ways of an idea that is only a start, whole", async () => {
  const projectId = await drafted(0, "Two men argue about an umbrella.");
  const id = newId();
  const lines = ["Mine.", "Yours, Man. That man and Mr. O'Brien-Jones."].map((text) => ({ id: newId(), speaker: "Man", text, kept: false, part: id, row: "R1" }));
  await make(projectId, "pitch", { round: 1, writer: { vendor: "google", model: "x" }, title: "Bus", premise: "", why: "", status: "ready", lines, parts: [{ id, name: "The bus", what: "", rows: ["R1"] }] });
  const [script, cut] = plays(council("Umbrella", { speaker: "Man", line: "Hello." }));
  const parts = script.say.parts.map((one) => ({ ...one, rows: ["R1"] }));
  await agents.play([{ ...script, say: { ...script.say, parts, others: [{ part: 2, take: "A1", place: "after", idea: "They own it together" }], people: [{ take: "A", name: "Man", is: "Otto" }, { take: "A", name: "Mr. O'Brien-Jones", is: "Karl" }, { take: "B", name: "Mine", is: "Nobody" }] } }, { when: "# The other ways", waitFor: "never", say: { ways: [] } }, cut]);
  const job = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(job.status, "succeeded", job.error);
  const { data } = await get(projectId, "pitch", String(job.result?.pitchId));
  assert.deepEqual(data.parts!.map(({ others = [] }) => others.map(({ place, idea, lines: said }) => [place, idea, ...said.map(({ speaker, text }) => `${speaker}: ${text}`)])), [[], [["instead", "They own it together", "Otto: Mine.", "Otto: Yours, Otto. That man and Karl."]], []]);
  const [, scene] = (await Snapshot.read(http, projectId)).scenes;
  assert.deepEqual(scene?.data.ways?.map(({ by, what, action }) => [by, what, action]), [["google", "They own it together", "Two chairs and a desk."]], "The scenes don't wait for whoever says what we see, so it looks as it does now.");
  // The same words in another order are another way, and in the same order they are none.
  const turned = (order: number[], speakers = ["Man", "Man"]) => ({ ...script, say: { ...script.say, others: [{ part: 2, take: "A1", place: "instead", idea: "Turned around" }], parts: parts.map((one, index) => (index === 1 ? { ...one, lines: order.map((at, turn) => ({ take: "", does: "", speaker: speakers[turn]!, text: lines[at]!.text, action: "" })) } : one)) } });
  const both = { ...cut, say: { ...cut.say, scenes: cut.say.scenes.map((scene, index) => ({ ...scene, lines: [["L1"], ["L2", "L3"], ["L4"]][index]!.map((line) => ({ line, action: "", pause: 0, seconds: 0 })) })) } };
  const waysOf = async (...film: Parameters<typeof turned>) => {
    await agents.play([turned(...film), both]);
    const { result } = await run(projectId, "write", { from: "drafts", round: 1 });
    return (await get(projectId, "pitch", String(result?.pitchId))).data.parts![1]!.others?.map(({ idea }) => idea);
  };
  assert.deepEqual([await waysOf([1, 0]), await waysOf([0, 1]), await waysOf([0, 1], ["Otto", "Otto"]), await waysOf([0, 1], ["Man", "Woman"])], [["Turned around"], undefined, undefined, ["Turned around"]]);
});

it("shows the script while it is written, part by part, and goes on from it after a crash", async () => {
  const projectId = await drafted(1);
  const [script, cut] = plays(council("Phones", R2, R4));
  await agents.play([script, { ...cut, waitFor: "cut" }]);
  const id = newId();
  await owner("/api/jobs", { id, type: "write", projectId, input: { from: "drafts", round: 1 } });
  const made = await until(async () => (await Snapshot.read(http, projectId)).list("pitch").find(({ data }) => data.madeFrom && data.status === "ready"), "the script");
  assert.deepEqual([made.data.outline, made.data.parts?.length, (await get(projectId, "job", id)).data.status, (await Snapshot.read(http, projectId)).scenes.length], [["The post", "The couch", "Card"], 3, "running", 0]);
  const library = new Library(http);
  const ctx = { http, library, jobId: id, projectId, writes: new Writes(library, id, {}), signal: new AbortController().signal, folder, progress: () => undefined } as unknown as JobContext;
  // While it is still being written, only what is finished is there.
  const past = await library.history(made.id, ctx.signal);
  assert.deepEqual([past[past.length - 1]?.after?.status, past[past.length - 1]?.after?.parts], ["writing", []]);
  await until(async () => (await agents.requests()).length === 2, "the cut to start");
  const again = await makeScript(ctx, await Snapshot.read(http, projectId), 1, "anthropic");
  assert.deepEqual([again.id, (await agents.requests()).length], [made.id, 2], "Nobody writes it a second time.");
  await agents.release("cut");
  await until(async () => (await get(projectId, "job", id)).data.status === "succeeded", "the scenes");
});

it("says what he wrote wherever the script says something else, and nowhere else", async () => {
  const projectId = await drafted(1, "Host: so how does it work\nBruno: well, I just record a quick video and send it to him\n\nPercy: ya we dont do that, this is bullshit [bleeped out]\nHost: audibly blink blink\n\nHost: how do you brag about it\nPercy: says something nobody understands");
  const lines = (...all: Partial<Record<"take" | "does" | "speaker" | "text" | "action", string>>[]) => all.map((one) => ({ take: "", does: "", speaker: "", text: "", action: "", ...one }));
  const parts = [
    { name: "How", rows: ["R1", "R2"], what: "", isOpen: false, lines: lines({ take: "R1" }, { speaker: "Bruno", text: "I record a video and send it." }) },
    { name: "No", rows: ["R3", "R4"], what: "", isOpen: false, lines: lines({ speaker: "Percy", text: "Yeah, we don't do that." }, { action: "SOUND: Bleep." }, { speaker: "Percy", text: "This is bullshit!" }, { does: "R4", speaker: "Host", action: "Blinks twice." }) },
    { name: "Brag", rows: ["R5", "R6"], what: "", isOpen: false, lines: lines({ speaker: "Host", text: "How do you show off?" }, { does: "R6", speaker: "Percy", text: "The self is a feed." }) },
  ];
  const cut = { filmLook: "", looks: [look("Host"), look("Bruno"), look("Percy")], places: [], scenes: [["L1", "L2"], ["L3", "L4", "L5", "L6"], ["L7", "L8"]].map((all, index) => ({ title: `Scene ${index}`, action: "", sound: "", ...seen("Host"), lines: all.map((line) => ({ line, action: "", pause: 0, seconds: 0 })) })), ways: [] };
  await agents.play([{ when: "# The takes", say: { title: "How", premise: "", outline: ["How", "No", "Brag"], parts, others: [], people: [], cast: [], left: [], made: "" } }, { when: "# The script, part by part", say: cut }]);
  const job = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(job.status, "succeeded", job.error);
  const { data } = await get(projectId, "pitch", String(job.result?.pitchId));
  assert.deepEqual(data.lines.map(({ from }) => from), ["owner", "editor", "owner", "editor", "owner", "editor", "editor", "editor"], "Only tidied up, it is still his.");
  assert.deepEqual(data.parts!.map(({ others = [] }) => others.map(({ from, idea, lines: his }) => [from, idea, ...his.map(({ speaker, text }) => `${speaker}: ${text}`)])), [
    [["owner", "What you wrote", "Host: so how does it work", "Bruno: well, I just record a quick video and send it to him"]],
    [],
    // Nobody ever reads out what he only described.
    [["owner", "What you wrote", "Host: how do you brag about it", "Percy: The self is a feed."]],
  ]);
  // The same words from somebody else, or turned around, are not what he wrote. His one row in two lines is.
  const how = (...all: Parameters<typeof lines>) => [{ ...parts[0]!, lines: lines(...all) }, ...parts.slice(1)];
  const answer = (made: object[]) => ({ when: "# The takes", say: { title: "How", premise: "", outline: ["How", "No", "Brag"], parts: made, others: [], people: [], cast: [], left: [], made: "" } });
  const [asks, first, second] = [{ speaker: "Host", text: "So how does it work?" }, { speaker: "Bruno", text: "Well, I just record a quick video." }, { speaker: "Bruno", text: "And send it to him." }];
  const hasHis = async (...all: Parameters<typeof lines>) => {
    const marks = all.map((_, index) => `L${index + 1}`);
    const rest = Array.from({ length: 6 }, (_, index) => `L${marks.length + index + 1}`);
    await agents.play([answer(how(...all)), { when: "# The script, part by part", say: { ...cut, scenes: [marks, rest.slice(0, 4), rest.slice(4)].map((some, index) => ({ ...cut.scenes[index]!, lines: some.map((line) => ({ line, action: "", pause: 0, seconds: 0 })) })) } }]);
    const { result, error } = await run(projectId, "write", { from: "drafts", round: 1 });
    const now = await Snapshot.read(http, projectId);
    assert(result, error);
    const onScene = now.scenes.find(({ id }) => id === (result.sceneIds as string[])[0])?.data.ways?.map(({ by }) => by);
    return [now.get("pitch", String(result.pitchId))?.data.parts?.[0]?.others?.map(({ from }) => from), onScene];
  };
  assert.deepEqual(await hasHis(asks, first, second), [undefined, undefined]);
  assert.deepEqual(await hasHis(asks, { ...first, speaker: "Percy" }, { ...second, speaker: "Percy" }), [["owner"], ["owner"]]);
  assert.deepEqual(await hasHis(first, second, asks), [["owner"], ["owner"]]);
});

it("gives a role he only describes to somebody of the studio, and never recasts anybody he calls by name", async () => {
  const projectId = await drafted(1, "A talk-show host meets Bruno.\nHost: so how does it work\nBruno: well, I just record a quick video\nHost and Bruno: blink\nHost: what a waste of time this is\nPercy: social media bad");
  const person = { description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" as const };
  const ids = [newId(), newId(), newId(), newId()];
  const data = { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
  await change([
    { op: "create", kind: "brand", id: ids[0], projectId: null, data }, { op: "create", kind: "character", id: ids[1], projectId: null, data: { ...person, name: "Dolores", description: "A veteran news anchor." } },
    { op: "create", kind: "character", id: ids[2], projectId: null, data: { ...person, name: "Mortimer Vance", likeness: "parodyPending" } }, { op: "create", kind: "character", id: ids[3], projectId: null, data: { ...person, name: "Zebediah", likeness: "blocked" } },
  ]);
  const line = (more: object) => ({ take: "", does: "", speaker: "", text: "", action: "", ...more });
  const part = (name: string, rows: string[], ...lines: object[]) => ({ name, rows, what: "", isOpen: false, lines });
  const say = { title: "Talk", premise: "", outline: ["How", "Blink", "Waste"], cast: [{ role: "Talk show host", name: "dolores" }], others: [], people: [], left: [], made: "", parts: [
    part("How", ["R1", "R2", "R3"], line({ take: "R2", action: "Leans in." }), line({ take: "R3" })), part("Blink", ["R4"], line({ does: "R4", speaker: "Host and Bruno", action: "The Host blinks, then Bruno." })),
    // Here the editor forgot who plays the host.
    part("Waste", ["R5", "R6"], line({ speaker: "Host", text: "Ask the host of any show. What a waste!" }), line({ take: "R6" })),
  ] };
  const cut = { filmLook: "", looks: [look("Bruno"), look("Percy")], places: [], scenes: [["L1", "L2"], ["L3"], ["L4", "L5"]].map((all, index) => ({ title: `Scene ${index}`, action: "", sound: "", ...seen("Dolores"), lines: all.map((one) => ({ line: one, action: "", pause: 0, seconds: 0 })) })), ways: [] };
  const script = { when: "# The script, part by part", say: cut };
  // Without a product the film is nobody's, and so is the studio's cast.
  await agents.play([{ when: "“dolores” in `cast` is nobody in the brief", say: { ...say, cast: [] } }, { when: "# The takes", say }, { ...script, say: { ...cut, scenes: cut.scenes.map((one) => ({ ...one, who: ["Bruno"] })) } }]);
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1 })).status, "succeeded");
  await patch(await get(projectId, "project", projectId), { brandId: ids[0] });

  await agents.play([{ when: "“Bruno” in `cast` is no role they describe but somebody they call by name", say }, { when: "# The takes", say: { ...say, cast: [...say.cast, { role: "Bruno", name: "Dolores" }] } }, script]);
  const job = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(job.status, "succeeded", job.error);
  const [asked] = (await agents.requests()).slice(-3);
  assert.match(asked?.prompt ?? "", /who can play a role in it\n+- Dolores\. A veteran news anchor\./);
  assert.doesNotMatch(asked?.prompt ?? "", /Mortimer Vance|Zebediah/);
  const now = await Snapshot.read(http, projectId);
  const made = now.get("pitch", String(job.result?.pitchId))!.data;
  assert.deepEqual(made.lines.map(({ speaker, text, action, from }) => [speaker, text, action, from]), [
    ["Dolores", "so how does it work", "As the talk show host. Leans in.", "owner"], ["Bruno", "well, I just record a quick video", undefined, "owner"],
    ["Dolores and Bruno", "", "Dolores blinks, then Bruno.", "editor"], ["Dolores", "Ask the host of any show. What a waste!", undefined, "editor"], ["Percy", "social media bad", undefined, "owner"],
  ]);
  // Only where the words are other ones, and there it is still her who says his.
  assert.deepEqual(made.parts!.map(({ others = [] }) => others.map(({ from, lines }) => [from, ...lines.map(({ speaker, text }) => `${speaker}: ${text}`)])), [[], [], [["owner", "Dolores: what a waste of time this is", "Percy: social media bad"]]]);
  assert.deepEqual(now.list("beat").filter(({ data: one }) => one.speaker === "Dolores").map(({ data: one }) => one.characterId), [ids[1], ids[1]]);
  assert(!now.list("character").some(({ data: one }) => one.name === "Host"));
  // The next brief already says who plays the host, so the editor doesn't say it again, and she keeps the role.
  const casting = [{ role: "talk show host", characterId: ids[1] }];
  assert.deepEqual(now.project.data.casting, casting);
  // A role nobody has is noticed once, also on a line of his own.
  const left = { ...say, cast: [], parts: say.parts.map((one, at) => (at === 0 ? { ...one, lines: [line({ take: "R2", action: "Looks at the Percy fan and the Visitor." }), ...one.lines.slice(1)] } : one)) };
  await patch(await get(projectId, "project", projectId), { idea: `${now.project.data.idea}\nA visitor waits outside.` });
  await agents.play([{ when: "nobody is called “Visitor”", say: { ...say, cast: [], left: [{ row: "R8", why: "Outside." }] } }, { when: "# The takes", say: { ...left, left: [{ row: "R8", why: "Outside." }] } }, script]);
  const second = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(second.status, "succeeded", second.error);
  // Nor does the script call her the host again because of that, in an action as little as before a line.
  const again = (await Snapshot.read(http, projectId)).get("pitch", String(second.result?.pitchId))!.data;
  assert.deepEqual([...new Set(again.lines.map(({ speaker }) => speaker))], ["Dolores", "Bruno", "Dolores and Bruno", "Percy"]);
  assert.equal(again.lines[2]?.action, "Dolores blinks, then Bruno.");
  assert.deepEqual((await get(projectId, "project", projectId)).data.casting, casting);
});

it("puts every line he kept in the script once, word for word, from any round", async () => {
  const projectId = await drafted(1, "A quiet phone.");
  const [draft] = (await Snapshot.read(http, projectId)).list("pitch");
  await patch(draft!, { round: 2, lines: [{ id: "l1", speaker: "Gail", text: "it's  ringing", kept: true }] });
  // A line he kept counts from any round. The rest of that round doesn't.
  const older = await make(projectId, "pitch", { ...draft!.data, round: 1, title: "Older draft", lines: [{ id: "l0", speaker: "Gail", text: "Is that  you?", kept: true }] });
  await agents.play([
    { ...plays(council("Kept", { row: "K2", speaker: "Gail" }, { row: "K1", speaker: "Gail" }))[0], when: "K1 has to be in the script exactly once" },
    ...plays(council("Kept", { row: "K2", speaker: "Gail" }, { speaker: "Gail", line: "Is that you?" })), { fail: "Nobody asked for this one." },
  ]);
  const job = await run(projectId, "write", { from: "drafts", round: 2 });
  assert.equal(job.status, "succeeded", job.error);
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(linesIn(now), ["So close.", "it's  ringing", "Is that  you?", "Dovetail"]);
  assert.deepEqual(now.get("pitch", String(job.result?.pitchId))?.data.lines.map(({ from }) => from), ["editor", draft!.id, older.id, "editor"]);
  assert.doesNotMatch((await agents.requests())[0]?.prompt ?? "", /Older draft/);
});

it("never writes twice, and never takes away a scene he touched", async () => {
  const projectId = await drafted(1);
  const written = [...plays(council("One", R2, R4)), { fail: "usage limit reached" }] as const;
  await agents.play([...written]);
  const id = newId();
  await owner("/api/jobs", { id, type: "write", projectId, input: { from: "drafts", round: 1 } });
  const job = await until(async () => {
    const { data } = await get(projectId, "job", id);
    return data.status === "succeeded" && data;
  }, "a script", 60_000);
  // The worker went down after the script landed and before it said so. The next one finds it there.
  const before = await Snapshot.read(http, projectId);
  await agents.play([]);
  const library = new Library(http);
  const again = await write.run({ http, library, jobId: id, projectId, writes: new Writes(library, id, {}), signal: new AbortController().signal, folder, progress: () => undefined } as unknown as JobContext, { from: "drafts", round: 1 });
  assert.deepEqual([again.sceneIds, again.shotIds], [job.result?.sceneIds, job.result?.shotIds]);
  assert.deepEqual([(await agents.requests()).length, (await Snapshot.read(http, projectId)).scenes.length], [0, before.scenes.length]);

  // Another round takes the place of what only the writers touched.
  await agents.play([...written]);
  const second = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(second.result?.replaced, 3);
  // He took a line out, long before the next one. Nothing in the scene shows it any more.
  const now = await Snapshot.read(http, projectId);
  await change([{ op: "delete", id: now.beatsOf(now.scenes[0]!.id)[0]!.id, baseRev: 1 }]);
  await agents.play([...written]);
  const third = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(third.result?.replaced, 0);
  assert.equal((await Snapshot.read(http, projectId)).scenes.length, 6);
});

it("steps aside when he picks a draft himself in the meantime", async () => {
  const projectId = await drafted(1);
  const [draft] = (await Snapshot.read(http, projectId)).list("pitch");
  await agents.play([{ ...plays(council("Council", R2, R4))[0], waitFor: "picked" }, plays(council("Council", R2, R4))[1], { tool: "claude", say: { filmLook: "Plain daylight.", places: [], looks: [look("Man")], scenes: [{ title: "His pick", action: "", sound: "", ...seen("Man"), beats: [{ kept: "", speaker: "Man", line: "Hi.", action: "", pause: 0, seconds: 0 }] }] } }, { fail: "usage limit reached" }]);
  const writing = run(projectId, "write", { from: "drafts", round: 1 });
  await until(async () => (await agents.requests()).length > 0, "the council to start");
  await run(projectId, "write", { pitchId: draft!.id, keptLineIds: [] });
  await agents.release("picked");
  const job = await writing;
  assert.deepEqual([job.status, job.result?.sceneIds, job.result?.shotIds], ["succeeded", [], []]);
  assert.deepEqual((await Snapshot.read(http, projectId)).scenes.map(({ data }) => data.title), ["His pick"]);
});

it("keeps a blocked person out of every picture, also by name", async () => {
  const projectId = await drafted(1);
  await make(projectId, "character", { name: "Percy Moloney", description: "Tall, red beard.", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "blocked" });
  await make(projectId, "character", { name: "Someone Else", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "blocked" });
  const shown = council("Shown", R2, R4);
  shown.scenes[1]!.camera = "Close on Percy.";
  await agents.play([{ ...plays(council("Hidden", R2, R4))[1], when: "Percy Moloney may not be in" }, ...plays(shown), { fail: "usage limit reached" }]);
  const job = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(job.status, "succeeded", job.error);
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(now.list("shot").map(({ data }) => data.camera).sort(), ["Close, from above.", "Medium two-shot, at eye level."]);
  assert.deepEqual(linesIn(now).slice(1, 3), HIS, "What he said stays in, whoever says it.");
  const prompts = (await agents.requests()).map(({ prompt }) => prompt).join();
  assert.doesNotMatch(prompts, /red beard|Someone Else/);
});

it("keeps the old script when he adds a line to it in the meantime", async () => {
  const projectId = await newProject();
  const picked = await make(projectId, "pitch", { round: 1, writer: { vendor: "anthropic", model: "x" }, title: "Bus", premise: "Lost.", why: "", status: "ready", lines: [] });
  const old = await make(projectId, "scene", scene("a0", "Old kitchen"));
  await agents.play([{ waitFor: "added", say: { filmLook: "Plain daylight.", places: [], looks: [look("Man")], scenes: [{ title: "New", action: "", sound: "", ...seen("Man"), beats: [{ kept: "", speaker: "Man", line: "Hi.", action: "", pause: 0, seconds: 0 }] }] } }]);
  const writing = run(projectId, "write", { pitchId: picked.id, keptLineIds: [] });
  await until(async () => (await agents.requests()).length > 0, "the writer to start");
  await make(projectId, "beat", beat(old.id, "a0", "Added just now"));
  // Still the first words of the idea, but he typed it.
  await patch(await get(projectId, "project", projectId), { title: "An" });
  await agents.release("added");
  assert.equal((await writing).result?.replaced, 0);
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(now.scenes.map(({ data }) => data.title), ["Old kitchen", "New"]);
  assert.equal(now.beatsOf(old.id)[0]?.data.line, "Added just now");
  assert.equal(now.project.data.title, "An");
});

it("offers other lines and leaves the line alone", async () => {
  const projectId = await newProject();
  const kitchen = await make(projectId, "scene", scene("a0", "Kitchen"));
  const said = await make(projectId, "beat", beat(kitchen.id, "a0", "I didn't lose it."));
  await agents.play([{ say: { alternates: [{ text: "I didn’t lose it", why: "The same" }, { text: "It's unsupervised.", why: "A technicality" }, { text: "It's on the 38.", why: "Exact" }] } }]);
  await make(projectId, "character", { name: "Man", description: "", notes: [{ id: "n1", text: "Never apologizes", author: { type: "owner", name: "Bruno" }, at: "2026-12-22T00:00:00Z" }], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
  const context = { ask: "alternates", beatId: said.id };
  assert.equal((await run(projectId, "crew", { prompt: "", context })).result?.reply, "2 more ways to say it.");
  assert.match((await agents.requests())[0]?.prompt ?? "", /# Who says it\n\n- Man\. Never apologizes\./);
  const { data } = await get(projectId, "beat", said.id);
  assert.equal(data.line, "I didn't lose it.");
  assert.deepEqual(data.alternates.map(({ text, why }) => [text, why]), [["It's unsupervised.", "A technicality"], ["It's on the 38.", "Exact"]]);
  await patch(await get(projectId, "scene", kitchen.id), { status: "approved" });
  assert.match((await run(projectId, "crew", { prompt: "", context })).error ?? "", /approved/);
});

it("keeps the crew in its project and says what it changed", async () => {
  const [projectId, elsewhere] = [await newProject(), await newProject()];
  const kitchen = await make(projectId, "scene", scene("a0", "Kitchen"));
  const said = await make(projectId, "beat", beat(kitchen.id, "a0", "I didn't lose it."));
  const edit = (project: string) => ({ name: "edit_script", args: { projectId: project, label: "Made him sorry", edits: [{ do: "changeBeat", beatId: said.id, rev: said.rev, line: "Sorry." }] } });
  const foreign = await make(elsewhere, "scene", scene("a0", "Somebody else's"));
  await agents.play([{ calls: [edit(elsewhere), { name: "list_projects", args: {} }, edit(projectId), { name: "read_scene", args: { sceneId: foreign.id } }, { name: "undo", args: { changeId: newId() } }], say: "He's sorry now." }]);
  const job = await run(projectId, "crew", { prompt: "Make him sorry", context: { room: "write", beatId: said.id } });
  assert.equal(job.result?.reply, "He's sorry now.");
  assert.deepEqual(job.result?.places, [{ label: "Made him sorry", sceneId: kitchen.id }]);
  const [first] = await agents.requests();
  assert.match(first?.heard[0] ?? "", /Stay in the project/);
  assert.match(first?.heard[1] ?? "", /can't use list_projects/);
  assert.match(first?.heard[3] ?? "", /isn't in the project/);
  assert.match(first?.heard[4] ?? "", /isn't in the project/);
  assert.match(first?.prompt ?? "", /The cursor is on the line “I didn't lose it\.”/);
  const changed = await get(projectId, "beat", said.id);
  assert.equal(changed.data.line, "Sorry.");
  assert.deepEqual(changed.updatedBy, { type: "agent", name: "The crew" });
  await owner(`/api/changes/${(job.result?.changeIds as string[])[0]}/revert`, { id: newId() });
  assert.equal((await get(projectId, "beat", said.id)).data.line, "I didn't lose it.");

  // It remembers what they said, and what it did before it broke down can still be undone.
  const again = await get(projectId, "beat", said.id);
  await agents.play([{ calls: [{ name: "edit_script", args: { projectId, label: "Sorry again", edits: [{ do: "changeBeat", beatId: again.id, rev: again.rev, line: "Fine." }] } }], fail: "connection lost" }]);
  const broken = await run(projectId, "crew", { prompt: "Again", context: {} });
  assert.match(String(broken.result?.reply), /stopped before it finished\. What it changed before that is here/);
  assert.equal((broken.result?.changeIds as string[]).length, 1);
  const requests = await agents.requests();
  assert.equal(requests.length, 1, "It doesn't start over after changing something.");
  assert.match(requests[0]?.prompt ?? "", /Director: Make him sorry\nYou: He's sorry now\./);
});

it("never starts a job twice when it breaks down after starting one", async () => {
  const projectId = await newProject();
  await agents.play([{ calls: [{ name: "start_job", args: { projectId, type: "pitch", input: { round: 9, writers: [{ vendor: "nobody", model: "x" }] } } }], fail: "connection lost" }]);
  const job = await run(projectId, "crew", { prompt: "More pitches", context: {} });
  assert.match(String(job.result?.reply), /already started something/);
  assert.equal((await Snapshot.read(http, projectId)).list("job").filter(({ data }) => data.type === "pitch").length, 1);
});

it("says at most two sentences, and never half a quote", () => {
  assert.equal(twoSentences("Cut it. Scene 2 ends on the look. I left the rest. Anything else?"), "Cut it. Scene 2 ends on the look.");
  assert.equal(twoSentences("The last line is now “See? Easy. Done.” in scene 1. It lands. More."), "The last line is now “See? Easy. Done.” in scene 1. It lands.");
  assert.equal(twoSentences("Done"), "Done");
});

it("counts a storyboard note from its line, its shot or its scene", async () => {
  const projectId = await newProject();
  await make(projectId, "scene", scene("a0", "First"));
  const second = await make(projectId, "scene", scene("a1", "Second"));
  const first = (await Snapshot.read(http, projectId)).scenes[0]!;
  await make(projectId, "beat", { ...beat(first.id, "a0", ""), advance: { type: "frames", frames: 100 } });
  await make(projectId, "beat", { ...beat(second.id, "a0", ""), advance: { type: "frames", frames: 50 } });
  const line = await make(projectId, "beat", { ...beat(second.id, "a1", ""), advance: { type: "frames", frames: 50 } });
  const now = await Snapshot.read(http, projectId);
  assert.equal(momentOf(now, { sceneId: second.id, start: 5 }), 105);
  assert.equal(momentOf(now, { sceneId: second.id, beatId: line.id, start: 5 }), 155);
  assert.equal(momentOf(now, { cutId: newId(), sceneId: second.id, start: 5 }), 5);
  assert.equal(momentOf(now, { start: 5 }), 5);
  assert.equal(momentOf(now, { sceneId: second.id }), undefined);
});

it("does his notes, leaves approved scenes alone and answers every one", async () => {
  const projectId = await newProject();
  const [open, locked] = [await make(projectId, "scene", scene("a0", "Kitchen")), await make(projectId, "scene", scene("a1", "Bus"))];
  const [line, safe] = [await make(projectId, "beat", beat(open.id, "a0", "Long line.")), await make(projectId, "beat", beat(locked.id, "a0", "Keep me."))];
  await patch(locked, { status: "approved" });
  const note = (body: string, target: DataOf<"note">["target"]) => make(projectId, "note", { body, state: "queued", target, source: "owner" });
  const all = [await note("Shorter", { beatId: line.id }), await note("Change this", { sceneId: locked.id }), await note("And this", {})];
  const [shorter, blocked, ignored] = all;
  const edit = (id: string, rev: number) => ({ name: "edit_script", args: { projectId, label: "Cut it down", edits: [{ do: "changeBeat", beatId: id, rev, line: "Short." }] } });
  const update = (id: string, state: string, reply: string) => ({ name: "update_note", args: { noteId: id, rev: 2, state, reply } });
  // The first update has an old rev, so it is refused. The second one still gets the edit.
  const stale = { name: "update_note", args: { ...update(shorter!.id, "done", "Too early.").args, rev: 1, state: "done" } };
  await agents.play([{ calls: [edit(line.id, line.rev), stale, update(shorter!.id, "done", "Cut it to one word."), edit(safe.id, safe.rev), update(blocked!.id, "failed", "That scene is approved."), update(newId(), "done", "Not mine.")], say: "Done." }]);
  const job = await run(projectId, "notes", { noteIds: all.map(({ id }) => id) });
  assert.deepEqual(job.result, { done: [shorter!.id], failed: [ignored!.id, blocked!.id] });
  const [request] = await agents.requests();
  assert.match(request?.heard[3] ?? "", /approved, so it stays/);
  assert.match(request?.heard[5] ?? "", /isn't in the project/);
  const done = (await get(projectId, "note", shorter!.id)).data;
  assert.equal(done.reply, "Cut it to one word.");
  assert.equal((await get(projectId, "beat", line.id)).data.line, "Short.");
  const [last] = await (await fetch(`${api}/api/entities/${line.id}/history`)).json();
  assert.equal(done.resultChangeId, last.changeId, "The note points at the change that answers it.");
  assert.equal((await get(projectId, "beat", safe.id)).data.line, "Keep me.");
  assert.match((await get(projectId, "note", ignored!.id)).data.reply ?? "", /didn't get to this one/);
});

it("screens a cut, tells the cold viewer nothing, and never shows a personal clip", async () => {
  const projectId = await newProject();
  const files = new Files(http, new FileCache(join(folder, "mine")));
  const clip = async (name: string, frames: number, facts: Partial<NewAsset> & { silentOnly?: boolean }) => {
    const path = await numberedClip(join(folder, name), { frames });
    return files.upload(path, { name, mime: "video/mp4", workspace: "studio", projectId, rights: "cleared", ...facts } as NewAsset);
  };
  const kitchen = await make(projectId, "scene", scene("a0", "Secret kitchen"));
  const said = await make(projectId, "beat", beat(kitchen.id, "a0", "Where is it?"));
  const [render, shot, personal] = [await clip("render.mp4", 96, { origin: "render" }), await clip("shot.mp4", 48, {}), await clip("me.mp4", 50, { silentOnly: true })];
  // ALM measures it by itself, whenever that is.
  await until(async () => (await get(projectId, "asset", render)).data.frames === 96, "a measured render");
  const section = (assetId: string, sceneId?: string) => ({ id: newId(), type: "clip" as const, assetId, in: 0, frames: 48, fit: "cover" as const, muted: false, ...(sceneId && { sceneId }) });
  const mix = { tracks: [], scores: [], duckDb: 0, targetLufs: -14 };
  const cut = await make(projectId, "cut", { name: "One", number: 1, status: "ready", sections: [section(shot, kitchen.id), section(personal)], mix, renderAssetId: render, format: { width: 480, height: 270, fps: 24 }, basis: {} });

  const found = { from: "0:00:00", to: "0:01:00", severity: "high", what: "It drags.", evidence: "Nothing moves." };
  await agents.play([{ tool: "codex", say: { story: "Somebody lost something.", findings: [] } }, { tool: "claude", say: { findings: [found] } }]);
  const job = await run(projectId, "panel", { cutId: cut.id, seats: ["coldViewer", "pace"] });
  assert.equal(job.status, "succeeded", job.error);
  const left = (await Snapshot.read(http, projectId)).list("note").map(({ data }) => data);
  const pace = left.find(({ seat }) => seat === "pace");
  assert.deepEqual([pace?.state, pace?.source, pace?.severity, pace?.body], ["draft", "panel", "high", "It drags.\nNothing moves."]);
  assert.deepEqual(pace?.target, { cutId: cut.id, start: 0, end: 24, sceneId: kitchen.id });
  assert.equal(left.find(({ seat }) => seat === "coldViewer")?.body, "What I saw: Somebody lost something.");
  const cold = (await agents.requests()).find(({ tool }) => tool === "codex");
  assert.equal(cold?.pictures, 1);
  assert.match(cold?.prompt ?? "", /0:00:00 Where is it\?/);
  assert.doesNotMatch(`${cold?.prompt}${cold?.role}`, /umbrella|Secret|Man:/);

  // A cutdown made from that render hides the clip one step further away.
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(privateRanges(now, cut), [{ start: 48, end: 96 }]);
  const cutdown = await make(projectId, "cut", { ...cut.data, number: 2, sections: [section(render)] });
  assert.match((await run(projectId, "panel", { cutId: cutdown.id, seats: [] })).error ?? "", /personal footage/);

  // The writers aren't shown the first frame of that render either.
  assert.equal(now.mayShow(now.get("asset", render)), false);
  assert.equal(now.mayShow(now.get("asset", shot)), true);

  // Words written after the render were never in it.
  await patch(said, { line: "Something newer." });
  await agents.play([{ tool: "codex", say: { story: "Nothing.", findings: [] } }]);
  const again = await run(projectId, "panel", { cutId: cut.id, seats: ["coldViewer"] });
  assert.match((again.result?.problems as string[])[0] ?? "", /changed after this cut was rendered/);
  assert.doesNotMatch((await agents.requests())[0]?.prompt ?? "", /Something newer/);
});

it("keeps his lines when a writer starts over with other words", () => {
  const line = (id: string, text: string, kept = false) => ({ id, text, kept });
  const kept = [line("1", "On the bus", true), line("2", "Gone.", true), line("9", "Third from the left.", true)];
  assert.deepEqual(withKept([line("1", "On the bus. It's going round."), line("2", "Something else.")], kept), [line("1", "On the bus. It's going round.", true), line("2", "Gone.", true), line("9", "Third from the left.", true)]);
});

it("draws with whoever the director chose, and goes on with them when the one before has no room", async () => {
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const FULL = { rateLimits: { primary: { usedPercent: 100, resetsAt: 1_798_322_338 }, secondary: null } };
  const geminiLeft = [{ window: "weekly" as const, fraction: 0.9 }];
  const projectId = await newProject();
  const kitchen = await make(projectId, "scene", scene("a0", "Kitchen"));
  const shot = await make(projectId, "shot", { sceneId: kitchen.id, order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24 });
  const hall = await make(projectId, "set", { name: "Hall", category: "location", description: "A long hall.", notes: "", referenceAssetIds: [] });
  const drawBy = async (provider: string) => {
    const takeId = newId();
    const job = await run(projectId, "draw", { shotId: shot.id, takeId, recipe: { provider, model: "image_generation", prompt: "A kitchen.", params: { aspect_ratio: "16:9" }, referenceAssetIds: [] } });
    assert.equal(job.status, "succeeded", job.error);
    return get(projectId, "asset", (await get(projectId, "take", takeId)).data.assetId!);
  };
  await owner("/api/settings", { imagesBy: "google" }, "PATCH");
  try {
    await agents.play([{ tool: "agy", draw: PNG }, { left: FULL }, { geminiLeft }]);
    assert.match((await drawBy("google")).data.rightsNote ?? "", /^Drawn with Gemini’s image tool/);
    // This page hasn't heard of it yet.
    assert.match((await drawBy("codex")).data.rightsNote ?? "", /^Drawn with Gemini’s image tool/);
    const place = await run(projectId, "place", { setId: hall.id });
    assert.equal(place.status, "succeeded", place.error);
    assert.deepEqual((await agents.requests()).map(({ tool }) => tool), ["agy", "agy", "agy"], "ChatGPT was never asked to draw.");

    // Somebody new from a photo, asked for while ChatGPT was the choice. It would put the photo into words first, and has no room.
    const photo = join(folder, "photo.png");
    // ALM knows a file by what is in it, so these are no other test's files.
    const other = (what: string) => Buffer.concat([Buffer.from(PNG, "base64"), Buffer.from(what)]).toString("base64");
    await writeFile(photo, Buffer.from(other("a photo"), "base64"));
    const face = await new Files(http, new FileCache(join(folder, "photos"))).upload(photo, { name: "photo.png", mime: "image/png", workspace: "studio", projectId: null, rights: "cleared", origin: "import" } as NewAsset);
    const gail = await make(projectId, "character", { name: "Gail", description: "Tall.", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [face], likeness: "fictional", stage: "mockup" });
    await owner("/api/settings", { imagesBy: "codex" }, "PATCH");
    const id = newId();
    await owner("/api/jobs", { id, type: "mockup", projectId, input: { characterId: gail.id, count: 1 } });
    await owner("/api/settings", { imagesBy: "google" }, "PATCH");
    await agents.play([{ tool: "agy", draw: other("a sketch") }, { left: FULL }, { geminiLeft }]);
    const sketcher = await startWorker(readConfig({ ALM_SESSION_FILE: sessionFile, ALM_WORK_DIR: join(folder, "sketcher"), ALM_WORKER_NAME: "test-sketcher" }), [mockup]);
    try {
      const sketch = await until(async () => {
        const { data } = await get(projectId, "job", id);
        return (data.notBefore !== undefined || !["queued", "running"].includes(data.status)) && data;
      }, "somebody new to be drawn");
      assert.equal(sketch.status, "succeeded", sketch.error ?? sketch.progress?.message);
    } finally {
      await sketcher.stop();
    }
    assert.deepEqual((await agents.requests()).map(({ tool, pictures }) => [tool, pictures]), [["agy", 1]], "The photo goes along, and nobody puts it into words.");

    // A film goes on with whom it began with, and so does the empty set that is drawn ahead for it.
    const theRun = newId();
    const pier = await make(projectId, "set", { name: "Pier", category: "location", description: "A long pier.", notes: "", referenceAssetIds: [] });
    const begun = await run(projectId, "draw", { shotId: shot.id, takeId: newId(), run: theRun, recipe: { provider: "google", model: "image_generation", prompt: "A pier.", params: { aspect_ratio: "16:9" }, referenceAssetIds: [] } });
    await owner("/api/settings", { imagesBy: "codex" }, "PATCH");
    await agents.play([{ tool: "agy", draw: other("a pier") }, { tool: "codex", left: ROOM, draw: other("another pier"), say: "Done." }, { geminiLeft }]);
    const ahead = await run(projectId, "place", { setId: pier.id, run: theRun, settings: begun.input.settings });
    assert.equal(ahead.status, "succeeded", ahead.error);
    assert.deepEqual((await agents.requests()).map(({ tool }) => tool), ["agy"]);
  } finally {
    await owner("/api/settings", { imagesBy: null }, "PATCH");
  }
});

it("draws for free while the subscription has room, and says when it goes on", async () => {
  const projectId = await newProject();
  const kitchen = await make(projectId, "scene", scene("a0", "Kitchen"));
  const shot = await make(projectId, "shot", { sceneId: kitchen.id, order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24 });
  const recipe = { provider: "codex", model: "image_generation", prompt: "A kitchen.", params: { aspect_ratio: "9:16" }, referenceAssetIds: [] };
  const ask = async () => {
    const takeId = newId();
    const job = await run(projectId, "draw", { shotId: shot.id, takeId, recipe });
    return { job, take: (await get(projectId, "take", takeId)).data };
  };
  const resetsAt = Math.floor(Date.now() / 1000) + 86_400;
  const left = (usedPercent: number, more: object = {}) => ({ rateLimits: { primary: { usedPercent, resetsAt }, secondary: null, credits: { hasCredits: true } }, ...more });
  const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

  await agents.play([{ left: left(79), draw: PNG, say: "Done." }]);
  const { job, take } = await ask();
  assert.equal(job.status, "succeeded", job.error);
  assert.equal(take.status, "ready");
  const { data: asset } = await get(projectId, "asset", take.assetId!);
  assert.deepEqual([asset.origin, asset.rights, asset.media], ["generated", "unknown", "image"]);
  const [asked] = await agents.requests();
  assert.match(asked?.prompt ?? "", /^A kitchen\.\n\nThe picture is 9:16\.$/);
  const isOff = (feature: string): boolean => asked?.args.some((one, index) => one === feature && asked.args[index - 1] === "--disable") ?? false;
  assert.deepEqual(["shell_tool", "unified_exec", "apps", "image_generation"].map(isOff), [true, true, true, false]);

  // Nearly used up, down to what costs credits, or anybody's guess.
  for (const [what, why] of [[left(80), /^Drawing waits until \w+day .*[AP]M, so your other agents have room\.$/], [left(10, { ordinaryUsageAllowed: false }), /^Drawing waits/], [{}, /can't see how much/]] as const) {
    await agents.play([{ left: what, draw: PNG, say: "Done." }]);
    const takeId = newId();
    const id = newId();
    await owner("/api/jobs", { id, type: "draw", projectId, input: { shotId: shot.id, takeId, recipe } });
    try {
      const waiting = await until(async () => {
        const { data } = await get(projectId, "job", id);
        return data.status === "queued" && data.notBefore !== undefined && data;
      }, "a drawing that waits");
      assert.match(waiting.progress?.message ?? "", why);
      assert.equal(waiting.attempt, 0, "Waiting costs it none of its chances.");
      const inAnHour = Date.parse(waiting.notBefore!) - Date.now();
      assert(inAnHour > 0 && inAnHour <= 3_600_000, "There can be room before the day it names.");
      assert.equal((await get(projectId, "take", takeId)).data.status, "waiting");
      assert.equal((await agents.requests()).length, 0, "Nothing was asked of it.");
    } finally {
      await owner(`/api/jobs/${id}/cancel`, {}).catch(() => undefined);
    }
  }

  // One of a scene that comes later waits for the one it follows, and goes on alone when that one fails.
  for (const [isDrawn, what] of [[true, { shows: ["the host", "Percy"] }], [false, { shows: ["the host", "Percy"] }], [true, { shows: [], place: "Late-night set" }], [true, { shows: ["the host"], place: "Late-night set" }]] as const) {
    const first = newId();
    const then = newId();
    const name = `held-${first}`;
    await agents.play([{ left: left(1), when: "The first.", waitFor: name, say: "Done.", ...(isDrawn && { draw: PNG }) }, { left: left(1), draw: PNG, say: "Done." }]);
    const start = (takeId: string, prompt: string, params: object) => run(projectId, "draw", { shotId: shot.id, takeId, recipe: { ...recipe, prompt, params } });
    const both = [start(first, "The first.", {})];
    await until(async () => (await agents.requests()).length === 1, "the first to start");
    both.push(start(then, "The second.", { after: [{ takeId: first, ...what }] }));
    await until(async () => (await Snapshot.read(http, projectId)).has(then), "the second to be asked for");
    await agents.release(name);
    assert.deepEqual((await Promise.all(both)).map(({ status }) => status), [isDrawn ? "succeeded" : "failed", "succeeded"]);
    const second = (await agents.requests()).find(({ prompt }) => prompt.startsWith("The second."));
    assert.equal(second?.pictures, isDrawn ? 1 : 0);
    // What a picture was drawn after stays with its file, for every check that comes later.
    const fileOf = async (takeId: string) => (await get(projectId, "asset", (await get(projectId, "take", takeId)).data.assetId!)).data;
    if (isDrawn) assert.deepEqual((await fileOf(then)).madeFrom, [(await get(projectId, "take", first)).data.assetId]);
    const place = "place" in what;
    const says = place ? (what.shows.length > 0 ? "It shows the host, in this place: Late-night set." : "It shows this place: Late-night set.") : "It shows the host and Percy.";
    const words = second?.prompt.split("Picture 1 that comes with this is an earlier frame of the same film. ")[1] ?? "";
    assert.equal(words.startsWith(says), isDrawn);
    if (!isDrawn) continue;
    // Each picture is there for one thing, and the rest of it stays out.
    assert.equal(/the same face, hair and clothes/.test(words), what.shows.length > 0);
    assert.equal(/the same room .* from the angle described above/.test(words), place);
    assert.equal(/same walls, furniture, things and materials\. The time of day and the light are the ones the scene names/.test(words), place, "The same room can be dark.");
    assert.equal(/expression and place that are described/.test(words), !place);
    assert.equal(/Whoever is in that frame is not in this one/.test(words), what.shows.length === 0);
    assert.equal(/Take nobody's face from it/.test(words), what.shows.length === 0);
  }

  // It hears whose picture each one is, so that nobody does what somebody else is said to do.
  const [face] = (await Snapshot.read(http, projectId)).list("take").flatMap(({ data }) => (data.status === "ready" ? data.assetId! : []));
  if (face) await derived(face);
  await agents.play([{ left: left(1), draw: PNG, say: "Done." }]);
  await run(projectId, "draw", { shotId: shot.id, takeId: newId(), recipe: { ...recipe, prompt: "Percy holds the phone.", referenceAssetIds: [face], params: { roles: { [face!]: "image_references" }, pictures: ["Percy"] } } });
  assert.match((await agents.requests())[0]?.prompt ?? "", /^Percy holds the phone\.\n\nPicture 1 is Percy\. .*nobody else does it/);
  assert.match(whoIsWho(["Gail", "Percy", "Bruno"]), /^Picture 1 is Gail, picture 2 is Percy and picture 3 is Bruno\. /);
  assert.equal(whoIsWho([]), "");
  // When he changes a picture, everybody's own one goes along with it.
  const [drawnTake] = (await Snapshot.read(http, projectId)).list("take").filter(({ data }) => data.status === "ready");
  await agents.play([{ left: left(1), draw: PNG, say: "Done." }]);
  await run(projectId, "draw", { shotId: shot.id, takeId: newId(), recipe: { ...recipe, prompt: "Percy looks up.", referenceAssetIds: [face], params: { roles: { [face!]: "image_references" }, pictures: ["Percy"], from: { takeId: drawnTake!.id, change: "closer" } } } });
  const [changed] = await agents.requests();
  assert.equal(changed?.pictures, 2);
  assert.match(changed?.prompt ?? "", /Picture 1 is Percy\. .*\n\nPicture 2 that comes with this is this same frame as it was drawn before\./s);
  // The product comes after the people, and only what it is counts.
  await agents.play([{ left: left(1), draw: PNG, say: "Done." }]);
  await run(projectId, "draw", { shotId: shot.id, takeId: newId(), recipe: { ...recipe, prompt: "She whispers into Whistle-Stop.", referenceAssetIds: [face], params: { roles: { [face!]: "image_references" }, product: "Whistle-Stop" } } });
  const shown = (await agents.requests())[0]?.prompt ?? "";
  assert.match(shown, /\n\nPicture 1 shows Whistle-Stop, the product, in use\. .* Take nothing else from that picture/);
  assert.doesNotMatch(shown, /Picture 1 is/);

  // A new place is drawn once with nobody in it, before the scene, and again only when he asks.
  const set = await make(projectId, "set", { name: "Late-night set", category: "location", description: "Two armchairs.", notes: "", referenceAssetIds: [] });
  const EMPTY = "with nobody in it: two armchairs.";
  const inPlace = (more: object = {}) => ({ shotId: shot.id, takeId: newId(), recipe: { ...recipe, prompt: "They talk.", params: { setId: set.id, empty: EMPTY, ...more } } });
  const drawnWith = async () => (await agents.requests()).map(({ prompt, pictures }) => [prompt.split("\n")[0], pictures]);
  await agents.play([{ left: left(1), when: EMPTY, draw: PNG, say: "Done." }, { left: left(1), draw: PNG, say: "Done." }]);
  const scened = await run(projectId, "draw", inPlace());
  assert.equal(scened.status, "succeeded", scened.error);
  const [asked1, asked2] = await agents.requests();
  assert.deepEqual(await drawnWith(), [[EMPTY, 0], ["They talk.", 1]]);
  assert.match(asked2?.prompt ?? "", /\n\nPicture 1 that comes with this is the place, Late-night set, before anybody was in it\./);
  assert.match(asked1?.prompt ?? "", /The picture is 16:9\.$/);
  const room = (await get(projectId, "set", set.id)).data;
  assert.deepEqual([room.emptyFrom, typeof room.emptyAssetId], [EMPTY, "string"]);
  const sceneFile = (await get(projectId, "asset", String(scened.result?.assetId))).data;
  assert.deepEqual(sceneFile.madeFrom, [room.emptyAssetId]);
  // Two files of one job, and each says how it was made.
  for (const { rightsNote } of [sceneFile, (await get(projectId, "asset", room.emptyAssetId!)).data]) assert.match(rightsNote ?? "", /^Drawn with ChatGPT/);
  // It is there already, as for a job that runs again after a crash or an hour's wait.
  await run(projectId, "draw", inPlace());
  assert.deepEqual((await drawnWith()).slice(2), [["They talk.", 1]]);
  // He blocked it since, while the job waited or before the next one. The scene is drawn, and the picture stays here.
  await patch(await get(projectId, "asset", room.emptyAssetId!), { rights: "blocked" });
  assert.equal((await run(projectId, "draw", inPlace())).status, "succeeded");
  assert.deepEqual((await drawnWith()).slice(3), [["They talk.", 0]]);
  await patch(await get(projectId, "asset", room.emptyAssetId!), { rights: "cleared" });
  // The frame it follows was fine when it was asked for, and is blocked by the time it is there. The job names it, so the drawing stops, as it would have at its start.
  const lead = newId();
  await agents.play([{ left: left(1), when: "The lead.", waitFor: "lead", draw: PNG, say: "Done." }, { left: left(1), draw: PNG, say: "Done." }]);
  const leading = run(projectId, "draw", { shotId: shot.id, takeId: lead, recipe: { ...recipe, prompt: "The lead." } });
  await until(async () => (await agents.requests()).length === 1, "the lead to be drawn");
  const behind = run(projectId, "draw", { shotId: shot.id, takeId: newId(), recipe: { ...recipe, prompt: "Behind.", params: { after: [{ takeId: lead, shows: ["the host"] }] } } });
  await until(async () => (await Snapshot.read(http, projectId)).list("job").some(({ data }) => data.type === "draw" && data.status === "running" && data.progress?.message === "Waiting for the drawing it follows"), "the second to wait");
  await patch(await get(projectId, "asset", room.emptyAssetId!), { rights: "blocked" });
  await agents.release("lead");
  assert.deepEqual((await Promise.all([leading, behind])).map(({ status }) => status), ["succeeded", "failed"]);
  assert.match((await behind).error ?? "", /is blocked/);
  assert.equal((await agents.requests()).length, 1, "Nothing of it went out.");
  await patch(await get(projectId, "asset", room.emptyAssetId!), { rights: "cleared" });

  // The second lane goes on as soon as the empty set is there, and waits for the drawing itself only for a face.
  for (const shows of [[], ["the host"]]) {
    const words = `${EMPTY} ${shows.length}`;
    const [held, first] = [`scene-${shows.length}`, newId()];
    await agents.play([{ left: left(1), when: words, draw: PNG, say: "Done." }, { left: left(1), when: "The first.", waitFor: held, draw: PNG, say: "Done." }, { left: left(1), draw: PNG, say: "Done." }]);
    const leads = run(projectId, "draw", { shotId: shot.id, takeId: first, recipe: { ...recipe, prompt: "The first.", params: { setId: set.id, empty: words } } });
    await until(async () => (await agents.requests()).length === 2, "the first scene to be drawn");
    const follows = run(projectId, "draw", inPlace({ empty: words, after: [{ takeId: first, shows, place: "Late-night set" }] }));
    if (shows.length === 0) assert.equal((await follows).status, "succeeded");
    await agents.release(held);
    assert.deepEqual((await Promise.all([leads, follows])).map(({ status }) => status), ["succeeded", "succeeded"]);
    const { prompt = "", pictures } = (await agents.requests()).find((one) => one.prompt.startsWith("They talk.")) ?? {};
    assert.equal(pictures, 1 + shows.length);
    assert.match(prompt, /Picture 1 that comes with this is the place/);
    assert.equal(/Picture 2 that comes with this is an earlier frame of the same film\. It shows the host\. .*expression and place that are described/.test(prompt), shows.length > 0);
  }

  // When it can't be drawn the scene is drawn all the same, and nobody tries again until he asks.
  const other = "A set nobody can draw.";
  await agents.play([{ left: left(1), when: other, say: "I'd rather not." }, { left: left(1), draw: PNG, say: "Done." }]);
  assert.equal((await run(projectId, "draw", inPlace({ empty: other }))).status, "succeeded");
  // An empty answer is tried once more.
  assert.deepEqual(await drawnWith(), [[other, 0], [other, 0], ["They talk.", 0]]);
  const failed = (await get(projectId, "set", set.id)).data;
  assert.deepEqual([failed.emptyFrom, failed.emptyAssetId], [other, undefined]);
  await run(projectId, "draw", inPlace({ empty: other }));
  assert.equal((await agents.requests()).length, 4);
  // Without room nothing is tried, and nothing is written down.
  await agents.play([{ left: left(80), draw: PNG, say: "Done." }]);
  const waits = newId();
  await owner("/api/jobs", { id: waits, type: "draw", projectId, input: inPlace({ empty: "Later." }) });
  await until(async () => (await get(projectId, "job", waits)).data.notBefore !== undefined, "a scene that waits");
  assert.equal((await get(projectId, "set", set.id)).data.emptyFrom, other);
  await owner(`/api/jobs/${waits}/cancel`, {}).catch(() => undefined);

  // On its page he asks for another one. Two presses are one picture.
  await agents.play([{ left: left(1), draw: PNG, say: "Done." }]);
  const again = await run(projectId, "place", { setId: set.id });
  assert.equal(again.status, "succeeded", again.error);
  const now = (await get(projectId, "set", set.id)).data;
  assert.equal(now.emptyAssetId, again.result?.assetId);
  assert.match(now.emptyFrom ?? "", /before anybody is here\..*\n\nLate-night set\. Two armchairs\./);
  assert.equal((await run(projectId, "place", { setId: set.id })).result?.assetId, now.emptyAssetId);
  assert.equal((await agents.requests()).length, 1);
  if (now.emptyAssetId) await derived(now.emptyAssetId);
  // Two at once: the first one saved counts, and the other one takes it.
  await agents.play([{ left: left(1), waitFor: "slower", draw: PNG, say: "Done." }]);
  const slower = run(projectId, "place", { setId: set.id, over: now.emptyAssetId });
  await until(async () => (await agents.requests()).length === 1, "the slower one to draw");
  await patch(await get(projectId, "set", set.id), { emptyAssetId: face });
  await agents.release("slower");
  assert.equal((await slower).result?.assetId, face);
  assert.equal((await get(projectId, "set", set.id)).data.emptyAssetId, face);

  // Close-ups of the look come last, and the empty set is drawn with them too.
  const FELT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4UaEBAAN0AWnL+tDXAAAAAElFTkSuQmCC";
  const picture = join(folder, "nose.png");
  await writeFile(picture, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQqDgBAAI0AWkYRiUPAAAAAElFTkSuQmCC", "base64"));
  const nose = await new Files(http, new FileCache(join(folder, "mine"))).upload(picture, { name: "nose.png", mime: "image/png", workspace: "studio", projectId: null, rights: "cleared" } as NewAsset);
  await derived(nose);
  await change([{ op: "create", kind: "brand", id: newId(), projectId: null, data: { name: "Felt", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], lookAssetIds: [nose] } }]);
  const kit = (await Snapshot.read(http, projectId)).list("brand").find(({ data }) => data.name === "Felt")!;
  await patch(await get(projectId, "project", projectId), { brandId: kit.id });
  await agents.play([{ left: left(1), when: "A set of felt.", draw: FELT, say: "Done." }, { left: left(1), draw: PNG, say: "Done." }]);
  const looks = { referenceAssetIds: [nose], params: { ...inPlace({}).recipe.params, look: 1, roles: { [nose]: "image_references" } } };
  const seen = await run(projectId, "draw", { ...inPlace({}), recipe: { ...inPlace({}).recipe, ...looks, params: { ...looks.params, empty: "A set of felt." } } });
  assert.equal(seen.status, "succeeded", seen.error);
  assert.deepEqual(await drawnWith(), [["A set of felt.", 1], ["They talk.", 2]]);
  const drawn = (await agents.requests()).at(-1)?.prompt ?? "";
  assert.match(drawn, /Picture 1 that comes with this is the place.*\n\nPicture 2 that comes with this is from this studio's finished films\. .* another person who isn't in this frame/);
  const felt = (await get(projectId, "set", set.id)).data.emptyAssetId!;
  await derived(felt);
  // With a face for everybody only the place needs the look, and there is a picture of it now.
  await agents.play([{ left: left(1), draw: PNG, say: "Done." }]);
  const known = await run(projectId, "draw", { ...inPlace({}), recipe: { ...inPlace({}).recipe, ...looks, params: { ...looks.params, empty: "A set of felt.", lookFor: "place" } } });
  assert.equal(known.status, "succeeded", known.error);
  const home = (await agents.requests())[0];
  assert.equal(home?.pictures, 1);
  assert.doesNotMatch(home?.prompt ?? "", /this studio's finished films/);
  assert.deepEqual((await get(projectId, "asset", felt)).data.madeFrom, [nose]);
  await agents.play([{ left: left(1), draw: FELT, say: "Done." }]);
  const onPage = await run(projectId, "place", { setId: set.id });
  assert.equal(onPage.status, "succeeded", onPage.error);
  assert.equal((await agents.requests())[0]?.pictures, 1);

  await agents.play([{ left: left(1), say: "I'd rather not." }]);
  assert.match((await ask()).take.reason ?? "", /Nothing was drawn/);

  // One busy moment sounds like a limit. The next try asks how much is left, and draws it.
  await agents.play([{ left: left(1), fail: "429 Too Many Requests", once: true }, { left: left(1), draw: PNG, say: "Done." }]);
  assert.equal((await ask()).job.status, "succeeded");
  // When it goes on saying so, the scene waits for room and isn't lost.
  await agents.play([{ left: left(1), fail: "You've hit your usage limit." }]);
  const full = newId();
  await owner("/api/jobs", { id: full, type: "draw", projectId, input: { shotId: shot.id, takeId: newId(), recipe } });
  await until(async () => (await get(projectId, "job", full)).data.notBefore !== undefined, "a scene that waits for room");
  const { status, progress } = (await get(projectId, "job", full)).data;
  assert.deepEqual([status, progress?.message], ["queued", "Drawing waits, so your other agents have room."]);
  assert.equal((await agents.requests()).length, 2);
  await owner(`/api/jobs/${full}/cancel`, {}).catch(() => undefined);
});

/** A film of six scenes: a card that is never drawn, and five to draw. */
const ofSix = () => {
  const one = council("Six", { speaker: "Host", line: "One." });
  const [post, couch, card] = one.scenes;
  const more = ["The hall", "The stairs", "The street"].map((title) => ({ ...couch!, title, action: `${title}, empty.`, beats: [said({ speaker: "Host", line: `${title}.` })] }));
  return { ...one, scenes: [post!, couch!, ...more, card!] };
};
const ROOM = { rateLimits: { primary: { usedPercent: 1, resetsAt: null }, secondary: null } };
const DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const STILL = "One still frame from a film";
const jobsOf = (now: Snapshot, run: string, type: string) => now.list("job").filter(({ data }) => data.type === type && data.input.run === run);
const takesByScene = (now: Snapshot) => now.scenes.map(({ id }) => {
  const shots = now.list("shot").filter(({ data }) => data.sceneId === id).map((one) => one.id);
  return now.list("take").filter(({ data }) => shots.includes(data.shotId)).map(({ data }) => data.status).join();
});

it("goes from an idea to a drawn wall by itself, with what he changed on the way", async () => {
  const projectId = await newProject();
  const runId = newId();
  await agents.play([
    { tool: "codex", when: "The stairs", left: ROOM, draw: DOT, say: "Done." },
    { tool: "codex", when: STILL, waitFor: "looked", left: ROOM, draw: DOT, say: "Done." },
    ...plays(ofSix()),
    { tool: "claude", say: pitched("A") }, { tool: "codex", say: pitched("B") }, { tool: "agy", fail: "quota exceeded" },
  ]);
  await owner("/api/jobs", { id: newId(), type: "pitch", projectId, input: { round: 1, writers: [], run: runId } });
  const drawing = async () => (await agents.requests()).filter(({ prompt }) => prompt.includes(STILL));
  await until(async () => (await drawing()).length === 2, "two drawings to start", 60_000);
  const early = await Snapshot.read(http, projectId);
  assert.deepEqual([jobsOf(early, runId, "write").length, jobsOf(early, runId, "draw").length], [1, 2], "Only what is being drawn has been asked for.");
  const stairs = early.scenes.find(({ data }) => data.title === "The stairs")!;
  await patch(stairs, { action: "The stairs, on fire." });
  await agents.release("looked");
  const done = await until(async () => {
    const now = await Snapshot.read(http, projectId);
    return takesByScene(now).filter((one) => one === "ready").length === 5 && now;
  }, "every scene to be drawn", 60_000);
  assert.deepEqual(takesByScene(done), ["ready", "ready", "ready", "ready", "ready", ""], "One drawing each, and none of the card.");
  const his = (await drawing()).find(({ prompt }) => prompt.includes("The stairs"));
  assert.match(his?.prompt ?? "", /The stairs, on fire\./);
  await until(async () => jobsOf(await Snapshot.read(http, projectId), runId, "draw").every(({ data }) => data.status === "succeeded"), "the last one to end");
  assert.equal((await Snapshot.read(http, projectId)).list("approval").length, 0);
});

it("asks the writers he set and draws as many at a time, and a run keeps what it started with", async () => {
  const projectId = await newProject();
  const runId = newId();
  await agents.play([
    { tool: "codex", when: STILL, waitFor: "all-looked", left: ROOM, draw: DOT, say: "Done." },
    ...plays(ofSix()),
    { tool: "codex", say: pitched("B") }, { fail: "Nobody asked for this one." },
  ]);
  await owner("/api/settings", { writers: ["openai"], drawingsAtOnce: 4 }, "PATCH");
  try {
    await owner("/api/jobs", { id: newId(), type: "pitch", projectId, input: { round: 1, writers: [], run: runId } });
  } finally {
    // He changes his mind right away. Who writes is for the next film.
    await owner("/api/settings", { writers: null }, "PATCH");
  }
  // Two of them wait for the picture of the same place that they follow. They have their turn all the same.
  const now = await until(async () => {
    const then = await Snapshot.read(http, projectId);
    return jobsOf(then, runId, "draw").filter(({ data }) => data.status === "running").length === 4 && then;
  }, "four drawings to start", 60_000);
  assert.deepEqual(now.list("pitch").filter(({ data }) => !data.madeFrom).map(({ data }) => [data.writer.vendor, data.status]), [["openai", "ready"]]);
  assert.equal(jobsOf(now, runId, "draw").length, 4, "The fifth is for the first one that is done.");
  await agents.release("all-looked");
  // How much the Mac does at once is for all films, from now on.
  await owner("/api/settings", { drawingsAtOnce: 2 }, "PATCH");
  await until(async () => takesByScene(await Snapshot.read(http, projectId)).filter((one) => one === "ready").length === 5, "every scene to be drawn", 60_000);
});

it("draws only the scenes that were added to a film, and never one that was there without a picture", async () => {
  const projectId = await newProject();
  const scene = await make(projectId, "scene", { order: "a0", title: "The porch", status: "open", action: "Rain drips from the roof.", sound: "" });
  const beat = await make(projectId, "beat", { sceneId: scene.id, order: "a0", line: "It was here a minute ago.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
  const shot = await make(projectId, "shot", { sceneId: scene.id, order: "a0", beatIds: [beat.id], title: "", camera: "Wide on the porch.", prompt: "", characterIds: [], params: {}, frames: 48 });
  const added = (title: string, line: string) => ({ title, action: "Somebody looks up.", sound: "", place: "", camera: `Close on ${title}.`, who: ["Host"], beats: [{ speaker: "Host", line, action: "", pause: 0, seconds: 0 }] });
  await agents.play([
    { tool: "codex", when: STILL, left: ROOM, draw: DOT, say: "Done." },
    { tool: "codex", say: { looks: [{ name: "Host", look: "Tall.", clothes: "A raincoat.", isReal: false }], places: [], scenes: [added("The gate", "Look up."), added("The roof", "Oh.")] } },
    { fail: "Nobody asked for this one." },
  ]);
  const runId = newId();
  // One at a time, so the second scene is only drawn because the first one went on to it.
  await owner("/api/settings", { writers: ["openai"], editor: "openai", drawingsAtOnce: 1 }, "PATCH");
  try {
    await owner("/api/jobs", { id: newId(), type: "write", projectId, input: { from: "film", add: 2, writer: "openai", run: runId } });
    const done = await until(async () => {
      const now = await Snapshot.read(http, projectId);
      const jobs = now.list("job").filter(({ data }) => data.type === "draw");
      return now.scenes.length === 3 && jobs.length >= 2 && jobs.every(({ data }) => !["queued", "running"].includes(data.status)) && now;
    }, "both new scenes to be drawn", 60_000);
    assert.deepEqual(takesByScene(done), ["", "ready", "ready"]);
    const jobs = done.list("job").filter(({ data }) => data.type === "draw");
    assert.deepEqual(jobs.map(({ data }) => data.input.sceneIds), [done.scenes.slice(1).map(({ id }) => id), done.scenes.slice(1).map(({ id }) => id)]);
    assert.deepEqual([done.get("shot", shot.id)?.rev, done.get("scene", scene.id)?.rev], [shot.rev, scene.rev], "Nothing about the scene that was there is another one.");
    assert.equal(done.list("job").some(({ data }) => data.type === "place"), false);
  } finally {
    await owner("/api/settings", { writers: null, editor: null, drawingsAtOnce: 2 }, "PATCH");
  }
});

it("stops where he says so, keeps what is there, and goes on in a new run", async () => {
  const projectId = await drafted(1, "Two people talk.");
  const runId = newId();
  const writers = plays(ofSix());
  await agents.play([{ tool: "codex", when: STILL, waitFor: "never", left: ROOM, draw: DOT, say: "Done." }, ...writers]);
  await owner("/api/jobs", { id: newId(), type: "write", projectId, input: { from: "drafts", round: 1, run: runId } });
  await until(async () => (await agents.requests()).filter(({ prompt }) => prompt.includes(STILL)).length === 2, "two drawings to start", 60_000);
  await owner(`/api/runs/${runId}/stop`, {});
  const stopped = await Snapshot.read(http, projectId);
  assert.deepEqual(jobsOf(stopped, runId, "draw").map(({ data }) => data.status), ["cancelled", "cancelled"]);
  assert.deepEqual(takesByScene(stopped), ["failed", "failed", "", "", "", ""]);
  const ctx = { http, projectId, signal: new AbortController().signal } as unknown as JobContext;
  assert.equal(await follow(ctx, { run: runId }, "again", "write", { from: "script" }), "stopped");
  await drawNext(ctx, { run: runId });
  assert.equal(jobsOf(await Snapshot.read(http, projectId), runId, "draw").length, 2);

  // Stopped a step earlier, the script he was watching doesn't look as if somebody still writes it.
  const early = await drafted(1, "Two people talk.");
  const other = newId();
  await agents.play([{ ...writers[0], waitFor: "never" }]);
  await owner("/api/jobs", { id: newId(), type: "write", projectId: early, input: { from: "drafts", round: 1, run: other } });
  const script = async () => (await Snapshot.read(http, early)).list("pitch").find(({ data }) => data.madeFrom);
  await until(async () => (await script())?.data.status === "writing", "the editor to start");
  await owner(`/api/runs/${other}/stop`, {});
  assert.deepEqual([(await script())?.data.status, (await script())?.data.why], ["failed", "Stopped before it was done."]);

  // "Go on" is a run of its own. Started twice, as after a crash, it still draws everything once.
  const next = newId();
  await agents.play([{ tool: "codex", when: STILL, left: ROOM, draw: DOT, say: "Done." }]);
  await Promise.all([drawNext(ctx, { run: next }), drawNext(ctx, { run: next }), drawNext(ctx, { run: next })]);
  const all = await until(async () => {
    const now = await Snapshot.read(http, projectId);
    return takesByScene(now).filter((one) => one.endsWith("ready")).length === 5 && now;
  }, "the rest to be drawn", 60_000);
  assert.deepEqual(takesByScene(all), ["failed,ready", "failed,ready", "ready", "ready", "ready", ""]);
});

it("waits for room with the drawing it follows, and keeps nobody else from going on", async () => {
  const projectId = await drafted(1, "Two people talk.");
  const runId = newId();
  const FULL = { rateLimits: { primary: { usedPercent: 99, resetsAt: Math.floor(Date.now() / 1000) + 86_400 }, secondary: null } };
  await agents.play([...plays(ofSix()), { tool: "codex", when: STILL, left: FULL }]);
  await owner("/api/jobs", { id: newId(), type: "write", projectId, input: { from: "drafts", round: 1, run: runId } });
  const waiting = await until(async () => {
    const jobs = jobsOf(await Snapshot.read(http, projectId), runId, "draw");
    return jobs.length === 2 && jobs.every(({ data }) => data.notBefore) && jobs;
  }, "both drawings to wait", 20_000);
  for (const { data } of waiting) assert.match(data.progress?.message ?? "", /^Drawing waits until/);
  await owner(`/api/runs/${runId}/stop`, {});
});

it("goes on past a scene that can't be drawn, and doesn't try it for ever", async () => {
  const projectId = await drafted(1, "Two people talk.");
  const runId = newId();
  await agents.play([
    { tool: "codex", when: "The hall", left: ROOM, say: "I'd rather not." }, { tool: "codex", when: STILL, left: ROOM, draw: DOT, say: "Done." },
    ...plays(ofSix()),
  ]);
  await owner("/api/jobs", { id: newId(), type: "write", projectId, input: { from: "drafts", round: 1, run: runId } });
  const over = await until(async () => {
    const now = await Snapshot.read(http, projectId);
    const jobs = jobsOf(now, runId, "draw");
    return jobs.length === 5 && jobs.every(({ data }) => !["queued", "running"].includes(data.status)) && now;
  }, "the run to end", 60_000);
  assert.deepEqual(takesByScene(over), ["ready", "ready", "failed", "ready", "ready", ""]);
});

it("starts the next drawing once the studio is back, however long it was away", async () => {
  const projectId = await drafted(1, "Two people talk.");
  await agents.play([...plays(ofSix())]);
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1 })).status, "succeeded");
  await agents.play([{ tool: "codex", when: STILL, left: ROOM, draw: DOT, say: "Done." }]);
  let away = 3;
  // Each of these is the end of the patience that every call has by itself.
  const flaky = Object.assign(Object.create(http) as Http, {
    json: (...call: Parameters<Http["json"]>) => (away-- > 0 ? Promise.reject(new Away("ALM can't be reached.")) : http.json(...call)),
  });
  const runId = newId();
  await drawNext({ http: flaky, projectId, signal: new AbortController().signal } as unknown as JobContext, { run: runId });
  assert.equal(jobsOf(await Snapshot.read(http, projectId), runId, "draw").length > 0, true);
  // A job that isn't ours any more stops asking.
  away = Number.POSITIVE_INFINITY;
  await assert.rejects(drawNext({ http: flaky, projectId, signal: AbortSignal.timeout(300) } as unknown as JobContext, { run: newId() }));
  await owner(`/api/runs/${runId}/stop`, {});
});

it("hands the settings on as they are, and a server that doesn't know them still gets its drawings", async () => {
  const projectId = await drafted(1, "Two people talk.");
  const set = { writers: ["anthropic"], editor: "google", drawingsAtOnce: 2, somethingNewer: true };
  await agents.play([...plays(ofSix()), { tool: "codex", when: STILL, waitFor: "never", left: ROOM, draw: DOT, say: "Done." }]);
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1 })).status, "succeeded");
  const sent: { settings?: unknown }[] = [];
  // As a server from before there were settings answers.
  const old = Object.assign(Object.create(http) as Http, {
    json: (...[shape, path, call]: Parameters<Http["json"]>) => {
      if (path !== "/api/jobs") return http.json(shape, path, call);
      const { input } = call?.json as { input: { settings?: unknown } };
      sent.push(input);
      if (input.settings) return Promise.reject(new Refused(422, "invalid", "unknown field `settings`, expected one of `shotId`, `takeId`, `recipe`, `run`", {}));
      return http.json(shape, path, call);
    },
  });
  const runId = newId();
  await drawNext({ http: old, projectId, signal: new AbortController().signal } as unknown as JobContext, { run: runId, settings: set });
  assert.deepEqual(sent.map(({ settings }) => settings), [set, undefined]);
  assert.equal(jobsOf(await Snapshot.read(http, projectId), runId, "draw").length, 1, "The first scene, and not the next one.");
  await owner(`/api/runs/${runId}/stop`, {});
});

it("finds who is new, draws what it can without them, and the rest once he said yes", async () => {
  const projectId = await drafted(1, "Two people talk, and somebody watches.");
  const film = { ...ofSix(), places: [{ name: "Dock", look: "Wet planks.", seating: "" }] };
  for (const at of [2, 4]) film.scenes[at]!.place = "Dock";
  Object.assign(film.scenes[2]!, { who: ["Zelda"], beats: [said({ speaker: "Zelda", line: "I saw it." })] });
  Object.assign(film.scenes[4]!, { who: ["Zelda"], beats: [said({ speaker: "Zelda", line: "Again." })] });
  const versions = ["Tall", "Small", "Round"].map((size) => ({ look: `${size}, with a red scarf.`, clothes: `${size} coat.` }));
  const zelda = { name: "Zelda", role: "main", isReal: false, who: "She has seen it all.", talks: "Slowly.", versions };
  const ringo = { ...zelda, name: "Ringo", role: "minor" };
  const casts = (people: readonly object[]) => ({ tool: "claude" as const, when: "# The finished script", say: { people } });
  const draws = { tool: "codex" as const, when: STILL, left: ROOM, draw: DOT, say: "Done." };
  await agents.play([draws, { ...draws, when: "Wide shot of the whole place" }, casts([ringo, zelda, ...newcomers(film)]), ...plays(film)]);
  const runId = newId();
  await owner("/api/jobs", { id: newId(), type: "write", projectId, input: { from: "drafts", round: 1, run: runId } });
  const now = await until(async () => {
    const then = await Snapshot.read(http, projectId);
    return jobsOf(then, runId, "draw").length === 3 && jobsOf(then, runId, "draw").every(({ data }) => data.status === "succeeded") && then;
  }, "the scenes without her to be drawn", 60_000);
  assert.deepEqual(takesByScene(now), ["ready", "ready", "", "ready", "", ""]);
  const by = (name: string) => now.list("character").find(({ data }) => data.name === name)!;
  const [she, host] = [by("Zelda"), by("Host")];
  assert.deepEqual([she.projectId, she.data.stage, she.data.role, she.data.description, she.data.wardrobe, she.data.backstory, she.data.speechStyle], [null, "mockup", "main", "Tall, with a red scarf.", "Tall coat.", "She has seen it all.", "Slowly."]);
  assert.deepEqual([host.data.stage, host.data.role], ["extra", "minor"]);
  assert.deepEqual(now.project.data.casting, [{ role: "Zelda", characterId: she.id }, { role: "Host", characterId: host.id }, { role: "Ringo", characterId: by("Ringo").id }], "Whoever is in it most comes first, and nobody says a word of Ringo's.");
  // Her place is drawn while he looks at her, so her first scene doesn't wait for it.
  const dock = await until(async () => (await Snapshot.read(http, projectId)).list("set").find(({ data }) => data.name === "Dock" && data.emptyAssetId), "the empty place", 60_000);
  assert.equal(jobsOf(await Snapshot.read(http, projectId), runId, "place").length, 1);
  const sketches = jobsOf(now, runId, "mockup");
  assert.deepEqual(sketches.map(({ data: { input: { settings: _, ...input } } }) => input), [{ characterId: she.id, count: 3, versions: versions.map(({ look: description, clothes: wardrobe }) => ({ description, wardrobe })), run: runId }]);
  assert(now.list("beat").filter(({ data }) => data.speaker === "Zelda").every(({ data }) => data.characterId === she.id));
  const cutting = (await agents.requests()).find(({ prompt }) => prompt.includes("# The script, part by part"));
  assert.match(cutting?.prompt ?? "", /Everybody in the script gets a look from somebody else/);
  // Another film doesn't know her, so its own Zelda would be somebody else.
  assert.equal((await Snapshot.read(http, await newProject())).list("character").some(({ id }) => id === she.id || id === host.id), false);

  await patch(she, { stage: "approved" });
  await drawNext({ http, projectId, signal: new AbortController().signal } as unknown as JobContext, { run: newId() });
  await until(async () => takesByScene(await Snapshot.read(http, projectId)).join() === "ready,ready,ready,ready,ready,", "her scenes to be drawn", 60_000);
  // A drawing of a film before this one can still be on its way, and has a hall too. Zelda is only in this one.
  const hers = (await agents.requests()).filter(({ prompt }) => prompt.includes(STILL) && /The hall|The street/.test(prompt) && prompt.includes("Zelda"));
  assert(hers.length > 0 && hers.every(({ pictures }) => pictures > 0));
  assert.equal((await agents.requests()).filter(({ prompt }) => prompt.includes("Wide shot of the whole place")).length, 1, "Nobody draws it a second time.");
  assert(dock);
  // The next film gets her as she is, also when his idea doesn't name her.
  const next = await drafted(1, "Two people talk.");
  await agents.play([casts(newcomers(film)), ...plays(film), { ...draws, waitFor: "never" }]);
  const again = newId();
  assert.equal((await run(next, "write", { from: "drafts", round: 1, run: again })).status, "succeeded");
  const later = await Snapshot.read(http, next);
  assert.deepEqual(later.project.data.casting?.map(({ role }) => role), ["Host"]);
  assert(later.list("beat").filter(({ data }) => data.speaker === "Zelda").every(({ data }) => data.characterId === she.id));
  await owner(`/api/runs/${again}/stop`, {});
});

it("draws somebody or a scene from a picture he put with what he said, and takes only what he means", async (t) => {
  const projectId = await newProject();
  const hall = await make(projectId, "scene", scene("a0", "Hall"));
  const shot = await make(projectId, "shot", { sceneId: hall.id, order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24 });
  const recipe = { provider: "codex", model: "image_generation", prompt: "A hall.", params: {}, referenceAssetIds: [] };
  // The same bytes would be the same file.
  const dot = () => Buffer.concat([Buffer.from(DOT, "base64"), Buffer.from(newId())]).toString("base64");
  const draws = (when?: string) => ({ tool: "codex" as const, left: ROOM, draw: dot(), say: "Done.", ...(when && { when }) });
  const drawing = async (params: object = {}) => {
    const takeId = newId();
    const job = await run(projectId, "draw", { shotId: shot.id, takeId, recipe: { ...recipe, params } });
    assert.equal(job.status, "succeeded", job.error);
    const id = String(job.result?.assetId);
    await derived(id);
    return { takeId, file: (await get(projectId, "asset", id)).data, id };
  };
  await agents.play([draws()]);
  const { id: his, takeId } = await drawing();
  const said = (text: string, picture: object = {}) => ({ sentences: text ? [{ text, marks: [] }] : [], marks: [], pictures: [{ assetId: his, ...picture }] });

  // In a scene it shows what he says of it, and without a word the light and the framing. Nobody gets a face from it.
  await agents.play([draws("this same frame"), draws()]);
  const lit = await drawing({ from: { takeId, change: "The light like this." }, note: said("The light like this.") });
  const mute = await drawing({ note: said("") });
  const [first, second] = await agents.requests();
  assert.match(first?.prompt ?? "", /Picture 1 that comes with this is this same frame.*Without a mark: The light like this\.\nThey put a picture with it\..*Picture 2 that comes with this is one the director put with what they said.* Take from it only what they say of it.*Nobody here is the person in that picture/s);
  assert.match(second?.prompt ?? "", /Picture 1 that comes with this is one the director put.*take the composition and the mood from it/s);
  assert.deepEqual([first?.pictures, second?.pictures, lit.file.madeFrom?.includes(his), mute.file.madeFrom], [2, 1, true, [his]]);

  const look = { description: "A tall man.", wardrobe: "A gray coat." };
  const who = await make(projectId, "character", { name: "Gus", ...look, notes: [], mannerisms: "", referenceAssetIds: [], likeness: "fictional", stage: "mockup", role: "main", mockups: [{ assetId: lit.id, ...look }] });
  const mockups = async () => (await get(projectId, "character", who.id)).data.mockups ?? [];
  const drawer = await startWorker(readConfig({ ALM_SESSION_FILE: sessionFile, ALM_WORK_DIR: join(folder, "drawer"), ALM_WORKER_NAME: "test-drawer" }), [mockup, develop]);
  t.after(() => drawer.stop());
  const seen = { description: "A round man with a red beard.", wardrobe: "A gray coat." };
  await agents.play([...["This one is the portrait", "This one is a caricature", "the boldest caricature"].map(draws), { tool: "codex", left: ROOM, when: "A tall man.", say: { ...seen, typical: ["the beard, red and wide"] } }]);
  // Who he is: three new ones with the face in the picture, and not another one of the old picture.
  const them = await run(projectId, "mockup", { characterId: who.id, count: 3, versions: [look], note: said("More like this.") });
  assert.equal(them.status, "succeeded", them.error);
  const fresh = (await mockups()).slice(1);
  assert.deepEqual(fresh.map(({ description, over }) => [description, over]), Array(3).fill([seen.description, undefined]));
  const sheets = (await agents.requests()).filter(({ prompt }) => prompt.includes("for the character sheet"));
  assert.equal(sheets.length, 3);
  for (const { prompt, pictures } of sheets) {
    assert.match(prompt, /red beard.*Picture 1 is the person this is about/s);
    assert.doesNotMatch(prompt, /as it was drawn before/);
    assert.equal(pictures, 1);
  }
  // He can choose how far it goes, and what is pushed is what this face has.
  assert.deepEqual(sheets.map(({ prompt }) => /This one is (?:the|a) (?:\w+ )?(?:portrait|caricature)/.test(prompt)), [true, true, true]);
  assert.equal(sheets.filter(({ prompt }) => prompt.includes("the beard, red and wide")).length, 2);
  // One thing from it: the version he looks at with that, and the words know it too.
  await derived(fresh[0]!.assetId);
  await agents.play([draws("for the character sheet"), { tool: "codex", left: ROOM, when: "A round man", say: { ...seen, wardrobe: "A brown leather jacket." } }]);
  const jacket = await run(projectId, "mockup", { characterId: who.id, count: 1, over: fresh[0]!.assetId, note: said("A jacket like this.", { what: "the jacket" }) });
  assert.equal(jacket.status, "succeeded", jacket.error);
  assert.deepEqual(((one) => [one?.wardrobe, one?.over])((await mockups()).at(-1)), ["A brown leather jacket.", fresh[0]!.assetId]);
  const last = (await agents.requests()).at(-1);
  assert.match(last?.prompt ?? "", /Picture 1 is this same picture as it was drawn before.*Picture 2 is one the director put with what they said\. Take only this from it: the jacket\..*not the person in it/s);
  assert.equal(last?.pictures, 2);

  // He has said yes, and only then finds the right photo. What was drawn of him before doesn't go along with it.
  const front = (await mockups()).at(-1)!.assetId;
  await derived(front);
  await patch(await get(projectId, "character", who.id), { stage: "approved", referenceAssetIds: [front], sheet: [{ id: "f", place: "front", assetId: front, candidateIds: [] }] });
  const count = (await mockups()).length;
  await agents.play([...["This one is the portrait", "This one is a caricature", "the boldest caricature"].map(draws), { tool: "codex", left: ROOM, when: "A round man", say: { ...seen, typical: ["the beard"] } }]);
  const again = { characterId: who.id, count: 3, versions: [{ ...seen, wardrobe: "A brown leather jacket." }], note: said("Make him look like this.") };
  // A run that is still going leaves him as he is.
  assert.deepEqual((await run(projectId, "mockup", { ...again, run: newId() })).result, { assetIds: [] });
  const remade = await run(projectId, "mockup", again);
  assert.equal(remade.status, "succeeded", remade.error);
  assert.equal((await mockups()).length, count + 3);
  assert.deepEqual((await agents.requests()).filter(({ prompt }) => prompt.includes("for the character sheet")).slice(-3).map(({ pictures }) => pictures), [1, 1, 1]);
  assert.equal((await get(projectId, "character", who.id)).data.sheet?.[0]?.assetId, front);

  // One face again, the way he says, and a few to choose from.
  const face = { place: "face" as const, feeling: "surprised" as const };
  await patch(await get(projectId, "character", who.id), { sheet: [{ id: "f", place: "front", assetId: front, candidateIds: [] }, { id: "s", ...face, candidateIds: [lit.id] }] });
  await agents.play([draws()]);
  const faces = await run(projectId, "develop", { characterId: who.id, only: { ...face, over: lit.id, count: 3, change: "Surprised, and not scared." } });
  assert.equal(faces.status, "succeeded", faces.error);
  const words = (await agents.requests()).map(({ prompt }) => prompt).filter((prompt) => prompt.includes("Surprised, and not scared."));
  assert.equal(words.length, 3);
  const place = (await get(projectId, "character", who.id)).data.sheet?.find(({ id }) => id === "s");
  // The pretend artist draws the same dot each time, and the same file is one picture.
  const drawn = [...new Set(faces.result?.assetIds as string[])];
  assert.deepEqual([place?.candidateIds, place?.assetId], [[...drawn, lit.id], undefined], "The old one stays, and nothing is chosen for him.");
});

it("waits for a place that is being drawn, and doesn't draw it a second time", async () => {
  const projectId = await drafted(1, "Two people talk.");
  const film = { ...ofSix(), places: [{ name: "Dock", look: "Wet planks.", seating: "" }] };
  film.scenes[0]!.place = "Dock";
  await agents.play([...plays({ ...film, scenes: film.scenes.slice(0, 2) })]);
  const written = await run(projectId, "write", { from: "drafts", round: 1 });
  assert.equal(written.status, "succeeded", written.error);
  const now = await Snapshot.read(http, projectId);
  const dock = now.list("set").find(({ data }) => data.name === "Dock")!;
  const draws = { tool: "codex" as const, left: ROOM, draw: DOT, say: "Done." };
  const empty = "Wide shot of the whole place";
  await agents.play([{ ...draws, when: empty, waitFor: "the-dock" }, { ...draws, when: STILL }]);
  const [ahead, runId] = [newId(), newId()];
  await owner("/api/jobs", { id: ahead, type: "place", projectId, input: { setId: dock.id, run: runId } });
  const asked = async (words: string) => (await agents.requests()).filter(({ prompt }) => prompt.includes(words)).length;
  await until(async () => (await asked(empty)) === 1, "the place to be drawn");
  await drawNext({ http, projectId, signal: new AbortController().signal } as unknown as JobContext, { run: runId });
  await until(async () => jobsOf(await Snapshot.read(http, projectId), runId, "draw")[0]?.data.progress?.message === "Drawing the empty set first", "the scene to need it");
  await agents.release("the-dock");
  await until(async () => takesByScene(await Snapshot.read(http, projectId)).join() === "ready,ready", "the scenes");
  assert.equal(await asked(empty), 1);
});

it("finds who is new in a script he wrote himself", async () => {
  const projectId = await drafted(0, "Wanda: I saw it all from here\nPercy: ya we dont do that");
  await make(projectId, "character", { name: "Percy", description: "Dry.", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
  const wanda = { name: "Wanda", role: "main", isReal: false, who: "", talks: "", versions: ["A", "B", "C"].map((one) => ({ look: `${one}.`, clothes: `${one}.` })) };
  await agents.play([{ tool: "claude", when: "# The finished script", say: { people: [wanda] } }, { tool: "claude", when: "# Their script, row by row", say: { ...council("Own", { row: "R1" }, { row: "R2" }), looks: [] } }, { tool: "codex", when: STILL, waitFor: "never", left: ROOM, draw: DOT, say: "Done." }]);
  const runId = newId();
  const job = await run(projectId, "write", { from: "idea", run: runId });
  assert.equal(job.status, "succeeded", job.error);
  const now = await Snapshot.read(http, projectId);
  assert.deepEqual(now.list("character").filter(({ data }) => data.stage && data.stage !== "approved").map(({ data }) => [data.name, data.stage]), [["Wanda", "mockup"]]);
  assert.equal(jobsOf(now, runId, "mockup").length, 1);
  assert.deepEqual(linesIn(now).slice(1, 3), ["I saw it all from here", "ya we dont do that"]);
  await owner(`/api/runs/${runId}/stop`, {});
});

it("lets go of somebody new whom he never met when the next script goes without them", async () => {
  const projectId = await drafted(1, "Two people talk.");
  const film = ofSix();
  const without = structuredClone(film);
  film.scenes[2]!.beats = [said({ speaker: "Yolanda", line: "I saw it." })];
  const main = { name: "Yolanda", role: "main", isReal: false, who: "", talks: "", versions: ["A", "B", "C"].map((one) => ({ look: `${one}.`, clothes: `${one}.` })) };
  const people = async () => (await Snapshot.read(http, projectId)).list("character").filter(({ data }) => data.stage && data.stage !== "approved").map(({ data }) => data.name).sort();
  const go = async (scenes: typeof film, more: readonly object[]) => {
    await agents.play([{ tool: "claude", when: "# The finished script", say: { people: more } }, ...plays(scenes), { tool: "codex", when: STILL, left: ROOM, draw: DOT, say: "Done." }]);
    const runId = newId();
    const { result } = await run(projectId, "write", { from: "drafts", round: 1, run: runId });
    await until(async () => jobsOf(await Snapshot.read(http, projectId), runId, "draw").every(({ data }) => data.status === "succeeded"), "the drawings");
    return result?.replaced;
  };
  assert.equal(await go(film, [main, ...newcomers(film)]), 0);
  assert.deepEqual(await people(), ["Host", "Yolanda"]);
  assert.equal(await go(without, []), 6);
  assert.deepEqual(await people(), ["Host"]);

  // Somebody the script only talks to is new and stays, and so does whoever he changed, though ALM drew them afterwards.
  const billy = { name: "Billy", role: "minor", isReal: false, who: "", talks: "", versions: [{ look: "A.", clothes: "A." }] };
  const calls = structuredClone(film);
  calls.scenes[3]!.beats = [said({ speaker: "Host", line: "Come on, Billy." })];
  assert.equal(await go(calls, [main, billy]), 6);
  assert.deepEqual(await people(), ["Billy", "Host", "Yolanda"]);
  const his = (await Snapshot.read(http, projectId)).list("character").find(({ data }) => data.name === "Yolanda")!;
  await patch(his, { description: "Tall, green coat." });
  await new Writes(new Library(http), newId(), {}).signedBy("ALM").edit("sketch", { kind: "character", id: his.id, projectId: null }, "Drew somebody new", () => ({ wardrobe: "A green coat." }));
  assert.equal(await go(without, []), 6);
  assert.deepEqual(await people(), ["Host", "Yolanda"]);
});

it("makes the storyboard all the same when nobody can say who is new", async () => {
  const projectId = await drafted(1, "Two people talk.");
  const [script, scenes] = plays(ofSix());
  await agents.play([{ when: "# The finished script", fail: "usage limit reached" }, script, scenes, { tool: "codex", when: STILL, waitFor: "never", left: ROOM, draw: DOT, say: "Done." }]);
  const runId = newId();
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1, run: runId })).status, "succeeded");
  const now = await Snapshot.read(http, projectId);
  assert.equal(now.scenes.length, 6);
  assert.equal(jobsOf(now, runId, "draw").length, 2, "Nobody waits for somebody who isn't there.");
  await owner(`/api/runs/${runId}/stop`, {});
});

it("goes on past scenes with somebody he blocked", async () => {
  const projectId = await drafted(1, "Two people talk.");
  await agents.play([...plays(ofSix())]);
  assert.equal((await run(projectId, "write", { from: "drafts", round: 1 })).status, "succeeded");
  await make(projectId, "character", { name: "Zed", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "blocked" });
  const now = await Snapshot.read(http, projectId);
  // The first two that a run comes to, so each of its two lanes meets one.
  for (const { id } of now.scenes.slice(0, 2)) await patch(now.list("beat").find(({ data }) => data.sceneId === id)!, { speaker: "Zed", line: "It is me." });
  await agents.play([{ tool: "codex", when: STILL, left: ROOM, draw: DOT, say: "Done." }]);
  const ctx = { http, projectId, signal: new AbortController().signal } as unknown as JobContext;
  const runId = newId();
  for (let lane = 0; lane < 2; lane++) await drawNext(ctx, { run: runId });
  const over = await until(async () => {
    const then = await Snapshot.read(http, projectId);
    return takesByScene(then).filter((one) => one === "ready").length === 3 && then;
  }, "the others to be drawn", 60_000);
  assert.deepEqual(takesByScene(over), ["", "", "ready", "ready", "ready", ""]);
});
