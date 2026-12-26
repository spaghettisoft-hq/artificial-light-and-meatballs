// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import type { ScratchVoice } from "../film";
import { Api, Store } from "../store";
import { insertScript } from "../story/paste";
import { parseScript } from "../story/parse";
import { timesOf } from "../story/read";
import { moveScene, setStatus } from "../story/scenes";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { jobIdFor } from "./job-id";
import { type Focus, VoiceKeeper } from "./keeper";

let store: Store;
let studio: FakeStudio;
let keeper: VoiceKeeper;
let typing: ReturnType<Focus["typing"]> = null;
let here: string | undefined;

async function open(lines: readonly string[], status: "open" | "approved" = "open"): Promise<void> {
  const beats = lines.map((line, at) => ({ id: `b${at}`, order: `a${at}`, line, speaker: "Gail" }));
  ({ store, studio } = await openFilm([{ id: "s1", status, beats }]));
  await vi.waitFor(() => expect(store.status).toBe("live"));
  keeper = new VoiceKeeper(store, PROJECT, { beatId: () => here, typing: () => typing });
}

afterEach(() => {
  vi.useRealTimers();
  keeper.close();
  store.close();
  typing = null;
  here = undefined;
});

const jobs = () => [...studio.entities.values()].flatMap((entity) => (entity.kind === "job" ? [entity] : []));
const asked = () => jobs().map(({ data }) => String(data.input.text));

/** What the worker does: a sound, its length, then the answer. */
async function say(text: string, durationMs: number): Promise<void> {
  const job = await vi.waitFor(() => {
    const found = jobs().find(({ data }) => data.input.text === text && data.status === "queued");
    if (!found) throw new Error(`Nobody asked for “${text}”.`);
    return found;
  });
  const assetId = studio.addMedia(`${text}.wav`, "audio/wav", text, { sha256: `sound of ${text}`, projectId: PROJECT });
  await studio.write({ label: "Timed a voice", ops: [{ op: "patch", id: assetId, baseRev: 1, patch: { durationMs, origin: "scratch" } }] });
  await studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: 1, patch: { status: "succeeded", result: { assetId } } }] });
}

/** From here on time passes only when a test says so, and never because the machine is slow. */
const holdTheClock = () => vi.useFakeTimers({ toFake: ["performance"] });
/** He does nothing for this long. Then the keeper has had every chance to ask. */
async function rest(ms: number): Promise<void> {
  vi.advanceTimersByTime(ms);
  keeper.look();
  await new Promise((resolve) => setTimeout(resolve, 20));
}

const framesOf = (id: string) => timesOf(store, PROJECT).beats.get(id)?.frames;

it("asks for a few at a time, from the line he is on, and never twice for the same words", async () => {
  here = "b2";
  await open(["One", "Two", "Three", "Four", "Three"]);
  await vi.waitFor(() => expect(asked().slice(0, 2)).toEqual(["Three", "Four"]));
  expect(asked().length).toBeLessThanOrEqual(3);
  for (const line of ["Three", "Four", "One", "Two"]) await say(line, 1000);
  await vi.waitFor(() => expect(framesOf("b1")).toBe(32));
  expect([...asked()].sort()).toEqual(["Four", "One", "Three", "Two"]);
});

it("waits for a pause in his typing, and goes silent at once when the words change", async () => {
  await open(["Is it ready?"]);
  await say("Is it ready?", 3000);
  await vi.waitFor(() => expect(framesOf("b0")).toBe(80));
  typing = { beatId: "b0", field: "line" };
  holdTheClock();
  store.edit("beat", "b0", "line", "Is it ready ye");
  expect(framesOf("b0")).toBe(37);
  await rest(600);
  store.edit("beat", "b0", "line", "Is it ready yet?");
  await rest(800);
  expect(asked()).toEqual(["Is it ready?"]);
  await rest(100);
  await say("Is it ready yet?", 2000);
  await vi.waitFor(() => expect(framesOf("b0")).toBe(56));
});

it("undoes to the words and the voice he had, with nothing new to make", async () => {
  await open(["Is it ready?"]);
  await say("Is it ready?", 3000);
  insertScript(store, PROJECT, parseScript("GAIL: Yes.\nGAIL: No."), { sceneId: "s1", beatId: "b0", at: 12 });
  store.edit("beat", "b0", "line", "Is it done?");
  store.endBurst();
  for (const line of ["Is it done?", "Yes.", "No."]) await say(line, 1000);
  await vi.waitFor(() => expect(framesOf("b0")).toBe(32));
  const count = asked().length;
  store.undo();
  store.undo();
  await settled(store);
  expect(store.notice).toBeNull();
  expect(store.list("beat", PROJECT).map(({ data }) => data.line)).toEqual(["Is it ready?"]);
  expect(framesOf("b0")).toBe(80);
  expect(asked()).toHaveLength(count);
});

it("waits for a whole name before it casts anybody", async () => {
  typing = { beatId: "b1", field: "speaker" };
  await open(["One", "Two"]);
  holdTheClock();
  store.edit("beat", "b1", "speaker", "Pa");
  await rest(600);
  store.edit("beat", "b1", "speaker", "Percy");
  await rest(800);
  expect(asked()).toEqual([]);
  await rest(100);
  await vi.waitFor(() => expect(asked().sort()).toEqual(["One", "Two"]));
  expect(new Set(jobs().map(({ data }) => JSON.stringify(data.input.voice))).size).toBe(2);
});

it("does not wait forever on a name field with nothing to say beside it", async () => {
  typing = { beatId: "b1", field: "speaker" };
  await open(["One", ""]);
  await vi.waitFor(() => expect(asked()).toEqual(["One"]));
});

it("asks for nothing while local voices are turned off, and goes on when they are back", async () => {
  await open([]);
  studio.setTools({ decided: true, selection: { tts: "none", stt: "none" } });
  await vi.waitFor(() => expect(store.tools.speaks).toBe(false));
  store.change("Add", (tx) => tx.create("beat", { id: "b0", projectId: PROJECT, data: { sceneId: "s1", order: "a0", speaker: "Gail", line: "One", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } }));
  await settled(store);
  keeper.look();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(asked()).toEqual([]);
  studio.setTools({ selection: { tts: "recommended", stt: "none" } });
  await vi.waitFor(() => expect(asked()).toEqual(["One"]));
});

it("asks for nothing on a device that has never heard that local voices are off", async () => {
  const film = await openFilm([{ id: "s1", beats: [{ id: "b0", order: "a0", line: "One", speaker: "Gail" }] }]);
  film.store.close();
  ({ studio } = film);
  studio.setTools({ decided: true, selection: { tts: "none", stt: "none" } });
  store = await Store.open({ database: `new-${PROJECT}`, api: new Api(studio.fetch) });
  keeper = new VoiceKeeper(store, PROJECT, { beatId: () => here, typing: () => typing });
  store.start();
  await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(asked()).toEqual([]);
});

it("asks once for two lines that say the same", async () => {
  await open(["Yes.", "Yes."]);
  await vi.waitFor(() => expect(asked()).toEqual(["Yes."]));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(jobs()).toHaveLength(1);
});

it("goes on to the second try when the first failed while he was away", async () => {
  await open(["One"]);
  const first = await vi.waitFor(() => {
    const [job] = jobs();
    if (!job) throw new Error("Nobody asked.");
    return job;
  });
  keeper.close();
  await studio.write({ label: "Failed", ops: [{ op: "patch", id: first.id, baseRev: 1, patch: { status: "failed", error: "No" } }] });
  await vi.waitFor(() => expect(store.get("job", first.id)?.data.status).toBe("failed"));
  keeper = new VoiceKeeper(store, PROJECT, { beatId: () => here, typing: () => typing });
  await vi.waitFor(() => expect(jobs()).toHaveLength(2));
});

it("moves past lines that failed for good while he was away", async () => {
  await open(["One", "Two", "Three", "Four"]);
  const voice = await vi.waitFor(() => {
    const [job] = jobs();
    if (!job) throw new Error("Nobody asked.");
    return job.data.input.voice as ScratchVoice;
  });
  keeper.close();
  for (const text of ["One", "Two", "Three"]) {
    for (const attempt of [1, 2]) {
      const id = await jobIdFor({ projectId: PROJECT, text, voice, attempt });
      await store.api.createJob({ id, type: "voice", projectId: PROJECT, input: { text, voice } });
      await studio.write({ label: "Failed", ops: [{ op: "patch", id, baseRev: 1, patch: { status: "failed", error: "No" } }] });
    }
  }
  await vi.waitFor(() => expect(store.list("job", PROJECT).filter(({ data }) => data.status === "failed")).toHaveLength(6));
  expect(asked()).not.toContain("Four");
  keeper = new VoiceKeeper(store, PROJECT, { beatId: () => here, typing: () => typing });
  await vi.waitFor(() => expect(asked()).toContain("Four"));
  expect(jobs()).toHaveLength(7);
});

it("makes a sound again when it was deleted", async () => {
  await open(["One"]);
  await say("One", 1000);
  await vi.waitFor(() => expect(framesOf("b0")).toBe(32));
  const sound = timesOf(store, PROJECT).voices.get("b0") ?? "";
  const { rev } = studio.entities.get(sound) ?? { rev: 0 };
  await studio.write({ label: "Delete", ops: [{ op: "delete", id: sound, baseRev: rev }] });
  await vi.waitFor(() => expect(asked()).toEqual(["One", "One"]));
});

it("moves on when the studio turns a line down", async () => {
  await open([`Far ${"too long ".repeat(400)}`, `Also ${"too long ".repeat(400)}`, "Three"]);
  await vi.waitFor(() => expect(asked()).toContain("Three"));
});

it("keeps the voice a scene was approved with, whatever is made or moved later", async () => {
  await open(["Yes."]);
  await say("Yes.", 1000);
  await vi.waitFor(() => expect(framesOf("b0")).toBe(32));
  setStatus(store, ["s1"], "approved");
  await settled(store);
  const heard = timesOf(store, PROJECT).voices.get("b0");
  store.change("Cast Gail", (tx) =>
    tx.create("character", { projectId: PROJECT, data: { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], voice: { engine: "scratch", voiceId: "bm_fable", speed: 1 }, likeness: "fictional" } }),
  );
  store.change("Add", (tx) => {
    tx.create("scene", { id: "s2", projectId: PROJECT, data: { order: "a5", title: "", status: "open", action: "", sound: "" } });
    tx.create("beat", { id: "c0", projectId: PROJECT, data: { sceneId: "s2", order: "a0", speaker: "Gail", line: "Yes.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } });
  });
  const job = await vi.waitFor(() => {
    const found = jobs().find(({ data }) => JSON.stringify(data.input.voice).includes("bm_fable"));
    if (!found) throw new Error("Nobody asked for the new voice.");
    return found;
  });
  const other = studio.addMedia("other.wav", "audio/wav", "other", { sha256: "other", projectId: PROJECT });
  await studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: 1, patch: { status: "succeeded", result: { assetId: other } } }] });
  await vi.waitFor(() => expect(timesOf(store, PROJECT).voices.get("c0")).toBe(other));
  moveScene(store, "s1", 1);
  expect(timesOf(store, PROJECT).voices.get("b0")).toBe(heard);
  await settled(store);
  expect(store.notice).toBeNull();
});

it("tries a failed line once more, then lets it be", async () => {
  await open(["One"]);
  for (const round of [1, 2]) {
    const job = await vi.waitFor(() => {
      const found = jobs().find(({ data }) => data.status === "queued");
      if (!found) throw new Error(`Round ${round} never came.`);
      return found;
    });
    await studio.write({ label: "Failed", ops: [{ op: "patch", id: job.id, baseRev: 1, patch: { status: "failed", error: "No" } }] });
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(jobs()).toHaveLength(2);
  expect(store.notice).toBeNull();
});
