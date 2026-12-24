import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type EntityOf, newId } from "../protocol";
import { Api, Store } from "../store";
import { FakeStudio } from "../test/studio";
import { type Heard, Memos } from "./memos";
import { MicrophoneError } from "./microphone";
import { RATE } from "./sound";

let studio: FakeStudio;
let database: string;
let heard: Heard[];
const open: { close: () => void }[] = [];

beforeEach(() => {
  studio = new FakeStudio();
  database = newId();
  heard = [];
});
afterEach(() => {
  for (const each of open.splice(0)) each.close();
});

/** The app on one device. Starting it again without closing the first is a crash. */
async function app(): Promise<Memos> {
  const store = await Store.open({ database, api: new Api(studio.fetch) });
  store.start();
  const memos = await Memos.open(database, { store, retryMs: 30, keptMs: 50, onHeard: (each) => heard.push(each) > 0 });
  open.push(memos, store);
  return memos;
}

const voice = (seconds: number) => Int16Array.from({ length: seconds * RATE }, (_, index) => 6000 * Math.sin(index / 9));
const pause = (seconds: number) => new Int16Array(seconds * RATE);

function say(memos: Memos, ...sounds: Int16Array[]): void {
  for (const sound of sounds) for (let at = 0; at < sound.length; at += 2000) memos.hear(sound.slice(at, at + 2000));
}

const jobs = () => [...studio.entities.values()].filter((each): each is EntityOf<"job"> => each.kind === "job" && each.data.type === "transcribe");
const waiting = async (count: number) => {
  await vi.waitFor(() => expect(jobs().filter(({ data }) => data.status === "queued")).toHaveLength(count));
  return jobs().filter(({ data }) => data.status === "queued");
};
const answer = (job: EntityOf<"job">, patch: Record<string, unknown>) => studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch }] });
const write = (job: EntityOf<"job">, text: string) => answer(job, { status: "succeeded", result: { text } });

it("stops when nobody has said anything for three minutes, or the Mac was asleep", async () => {
  const memos = await app();
  memos.begin("idea");
  memos.stay();
  say(memos, voice(1), pause(170), voice(1), pause(170));
  expect(memos.listening).toMatchObject({ box: "idea", staysOn: true });
  say(memos, pause(15));
  expect(memos.listening).toBeUndefined();
  expect(memos.talking("idea")).toMatchObject({ phase: "off", staysOn: false, why: "quiet" });

  memos.begin("idea");
  say(memos, voice(1));
  const now = performance.now();
  vi.spyOn(performance, "now").mockImplementation(() => now + 60_000);
  say(memos, voice(1));
  vi.restoreAllMocks();
  expect(memos.listening).toBeUndefined();
});

it("turns each phrase into words while he goes on talking", async () => {
  const memos = await app();
  memos.begin("idea");
  say(memos, voice(1), pause(5));
  const [first] = await waiting(1);
  expect(memos.talking("idea")).toMatchObject({ phase: "listening", hasSpoken: true, waiting: 1 });
  await write(first!, "It is a talk show.");
  await vi.waitFor(() => expect(heard.map(({ text }) => text)).toEqual(["It is a talk show."]));
  expect(memos.talking("idea").waiting).toBe(0);

  // He stops right after the last word.
  say(memos, voice(1));
  memos.end();
  const [second] = await waiting(1);
  expect(memos.talking("idea")).toMatchObject({ phase: "off", waiting: 1 });
  await write(second!, "The guest is a kettle.");
  await vi.waitFor(() => expect(memos.talking("idea").waiting).toBe(0));
  expect(heard.map(({ index, text }) => [index, text])).toEqual([[0, "It is a talk show."], [1, "The guest is a kettle."]]);
  // None of his voice stays on this device.
  await vi.waitFor(async () => expect(await left()).toEqual([0, 0]));
});

it("hands words on in the order he said them, and passes over silence", async () => {
  const memos = await app();
  memos.begin("idea");
  say(memos, voice(1), pause(5), voice(1), pause(5), voice(1), pause(5));
  const [first, second, third] = await waiting(3);
  await write(third!, "Three.");
  await write(second!, "");
  expect(heard).toEqual([]);
  await write(first!, "One.");
  await vi.waitFor(() => expect(heard.map(({ index, text }) => [index, text])).toEqual([[0, "One."], [2, "Three."]]));
});

it("hands every phrase on once to a field that saves in the store, which tells everybody at once", async () => {
  const store = await Store.open({ database, api: new Api(studio.fetch) });
  store.start();
  const film = newId();
  store.change("A film", (tx) => void tx.create("project", { id: film, projectId: null, data: { type: "commercial", title: "A", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false } }));
  const memos = await Memos.open(database, {
    store, retryMs: 30, keptMs: 50,
    onHeard: (each) => {
      heard.push(each);
      return store.change("Say the idea", (tx) => tx.patch("project", film, { idea: heard.map(({ text }) => text).join(" ") })) !== null;
    },
  });
  open.push(memos, store);
  memos.begin("idea");
  say(memos, voice(1), pause(5), voice(1), pause(5), voice(1), pause(5));
  for (const [index, job] of (await waiting(3)).entries()) await write(job, ["One.", "Two.", "Three."][index]!);
  await vi.waitFor(() => expect(heard.map(({ index }) => index)).toEqual([0, 1, 2]));
  expect(store.get("project", film)?.data.idea).toBe("One. Two. Three.");
});

/** One after the other, because it is asked for as he goes on. */
const next = async (seen: string[]) => {
  await vi.waitFor(() => expect(jobs().some(({ id }) => !seen.includes(id))).toBe(true));
  const job = jobs().find(({ id }) => !seen.includes(id))!;
  seen.push(job.id);
  return job;
};
const spans = (job: EntityOf<"job">) => [Number(job.data.input.from) / RATE, Number(job.data.input.to) / RATE].map((each) => Math.round(each));

it("shows a draft while he pauses in a thought, and the field gets only the whole of it", async () => {
  const memos = await app();
  const seen: string[] = [];
  memos.begin("idea");
  say(memos, voice(1), pause(1));
  await write(await next(seen), "Make sure we re");
  await vi.waitFor(() => expect(memos.talking("idea")).toMatchObject({ draft: "Make sure we re", waiting: 1, isStuck: false }));
  say(memos, voice(1), pause(1));
  await write(await next(seen), "Do this after.");
  await vi.waitFor(() => expect(memos.talking("idea").draft).toBe("Make sure we re Do this after."));
  say(memos, voice(1));
  memos.end();
  expect(heard).toEqual([]);
  const whole = await next(seen);
  expect(spans(whole)).toEqual([0, 5]);
  // It is there until the words are.
  expect(memos.talking("idea")).toMatchObject({ draft: "Make sure we re Do this after.", waiting: 1 });
  await write(whole, "Make sure we redo this after, please.");
  await vi.waitFor(() => expect(heard.map(({ text }) => text)).toEqual(["Make sure we redo this after, please."]));
  expect(memos.talking("idea")).toMatchObject({ draft: "", waiting: 0 });
  // Each part of it has its own time.
  const times = heard[0]!.times!;
  expect(times.map(([end]) => end)).toEqual([18, 30, 37]);
  const ends = times.map(([, , to]) => (to - heard[0]!.from) / 1000);
  for (const [index, end] of [1.65, 3.65, 5].entries()) expect(ends[index]).toBeCloseTo(end, 0);
  expect(times[1]![1]).toBe(times[0]![2]);
});

it("ends a thought sooner when the microphone stays on", async () => {
  const memos = await app();
  memos.begin("idea");
  memos.stay();
  say(memos, voice(1), pause(1), voice(1), pause(2), voice(1), pause(1));
  // And the draft of what he says now.
  expect((await waiting(2)).map(spans)).toEqual([[0, 5], [4, 7]]);
});

it("keeps the draft when the whole of it can't be written down, and says that the end is missing", async () => {
  const memos = await app();
  const seen: string[] = [];
  memos.begin("idea");
  say(memos, voice(1), pause(1));
  await write(await next(seen), "More rain.");
  await vi.waitFor(() => expect(memos.talking("idea").draft).toBe("More rain."));
  say(memos, voice(1));
  memos.end();
  for (let time = 0; time < 3; time++) await answer(await next(seen), { status: "failed", error: "The model is gone." });
  await vi.waitFor(() => expect(heard.map(({ text }) => text)).toEqual(["More rain."]));
  expect(memos.talking("idea")).toMatchObject({ draft: "", waiting: 0, isMissing: true });
});

it("keeps two recordings for one field in order, whichever is written down first", async () => {
  const memos = await app();
  for (let time = 0; time < 2; time++) {
    memos.begin("idea");
    say(memos, voice(1));
    memos.end();
  }
  memos.begin("note");
  say(memos, voice(1));
  memos.end();
  const [first, second, note] = await waiting(3);
  await write(second!, "sells hats.");
  await write(note!, "More rain.");
  // Another field doesn't wait.
  await vi.waitFor(() => expect(heard.map(({ text }) => text)).toEqual(["More rain."]));
  expect(memos.talking("idea").waiting).toBe(2);
  await write(first!, "A dog");
  await vi.waitFor(() => expect(heard.map(({ text }) => text)).toEqual(["More rain.", "A dog", "sells hats."]));
  expect(memos.talking("idea").waiting).toBe(0);
  await vi.waitFor(async () => expect(await left()).toEqual([0, 0]));
});

it("keeps everything up to the moment the app closed, in the middle of a sentence", async () => {
  const before = await app();
  before.begin("idea");
  say(before, voice(1), pause(5));
  const [first] = await waiting(1);
  await write(first!, "It is a talk show.");
  // The line goes, he talks on, and the app closes. Nothing told it to finish.
  await vi.waitFor(() => expect(heard).toHaveLength(1));
  studio.isDown = true;
  say(before, voice(2));
  await vi.waitFor(async () => expect((await left())[1]).toBe(64));
  open.splice(0).forEach((each) => each.close());

  studio.isDown = false;
  heard = [];
  const after = await app();
  const [rest] = await waiting(1);
  expect(rest!.data.input.to).toBe(8 * RATE);
  expect([...studio.memos.values()][0]).toHaveLength(8 * RATE * 2);
  await write(rest!, "And the guest is");
  await vi.waitFor(() => expect(heard.map(({ index, text }) => [index, text])).toEqual([[0, "It is a talk show."], [1, "And the guest is"]]));
  expect(after.talking("idea")).toMatchObject({ phase: "off", waiting: 0 });
  await vi.waitFor(async () => expect(await left()).toEqual([0, 0]));
});

it("finds a phrase again when the app closed before the last of its sound was on disk", async () => {
  studio.isDown = true;
  const before = await app();
  before.begin("idea");
  say(before, voice(1), pause(5), voice(1), pause(5));
  await vi.waitFor(async () => expect((await left())[1]).toBe(96));
  open.splice(0).forEach((each) => each.close());
  // The second phrase is noted, and its end isn't there.
  await dropFrom(8.8 * RATE * 2);
  studio.isDown = false;
  await app();
  const [first, second] = await waiting(2);
  await write(first!, "One.");
  await write(second!, "Two.");
  await vi.waitFor(() => expect(heard.map(({ text }) => text)).toEqual(["One.", "Two."]));
  await vi.waitFor(async () => expect(await left()).toEqual([0, 0]));
});

it("keeps a recording for a while after its words are in the field, or until he has sent them", async () => {
  const store = await Store.open({ database, api: new Api(studio.fetch) });
  store.start();
  const memos = await Memos.open(database, { store, onHeard: (each) => heard.push(each) > 0 });
  open.push(memos, store);
  memos.begin("idea");
  say(memos, voice(1));
  memos.end();
  await write((await waiting(1))[0]!, "One.");
  await vi.waitFor(() => expect(memos.talking("idea").waiting).toBe(0));
  await new Promise((done) => setTimeout(done, 80));
  expect((await left())[0]).toBe(1);
  // Not for what he sent from another field.
  memos.settle("note");
  await new Promise((done) => setTimeout(done, 30));
  expect((await left())[0]).toBe(1);
  memos.settle("idea");
  await vi.waitFor(async () => expect(await left()).toEqual([0, 0]));
});

it("sends it all again to a studio that started over without it", async () => {
  const memos = await app();
  memos.begin("idea");
  say(memos, voice(1), pause(5));
  await waiting(1);
  studio.memos.clear();
  say(memos, voice(1), pause(5));
  await waiting(2);
  expect([...studio.memos.values()][0]).toHaveLength(12 * RATE * 2);
});

it("tries a phrase again, and goes on without it when it can't be written down", async () => {
  const memos = await app();
  memos.begin("idea");
  say(memos, voice(1), pause(5), voice(1), pause(5));
  memos.end();
  const [first, second] = await waiting(2);
  await write(second!, "The guest is a kettle.");
  let failing = first!;
  for (let time = 0; time < 3; time++) {
    await answer(failing, { status: "failed", error: "The model is gone." });
    if (time < 2) failing = (await waiting(1))[0]!;
  }
  await vi.waitFor(() => expect(heard.map(({ text }) => text)).toEqual(["The guest is a kettle."]));
  // He has to hear that something is missing.
  expect(memos.talking("idea")).toMatchObject({ waiting: 0, isMissing: true });
});

it("stops the microphone he let go of before it was ready, and says why there is none", async () => {
  const store = await Store.open({ database, api: new Api(studio.fetch) });
  let ready: (microphone: { stop: () => void }) => void = () => undefined;
  const stop = vi.fn();
  const microphone = vi.fn(() => new Promise<{ stop: () => void }>((resolve) => (ready = resolve)));
  const memos = await Memos.open(database, { store, onHeard: () => true, microphone });
  open.push(memos, store);
  const listening = memos.listen("idea");
  expect(memos.talking("idea").phase).toBe("opening");
  memos.stop();
  ready({ stop });
  await listening;
  expect(stop).toHaveBeenCalledOnce();
  expect(memos.talking("idea").phase).toBe("off");
  expect(await left()).toEqual([0, 0]);

  microphone.mockRejectedValueOnce(new MicrophoneError("refused"));
  await memos.listen("idea");
  expect(memos.talking("idea")).toMatchObject({ phase: "off", why: "refused" });
});

it("isn't done with what he says before the last of it has come from the microphone", async () => {
  const store = await Store.open({ database, api: new Api(studio.fetch) });
  store.start();
  let hear: (samples: Int16Array<ArrayBuffer>) => void = () => undefined;
  let closed: () => void = () => undefined;
  const microphone = async ({ onSound }: { onSound: typeof hear }) => {
    hear = onSound;
    return { stop: () => new Promise<void>((resolve) => (closed = resolve)) };
  };
  const memos = await Memos.open(database, { store, onHeard: (each) => heard.push(each) > 0, microphone });
  open.push(memos, store);
  await memos.listen("idea");
  hear(voice(1));
  memos.stop();
  // Return looks at this, and must wait.
  expect(memos.talking("idea")).toMatchObject({ phase: "off", isReady: false });
  hear(voice(0.5));
  closed();
  const [phrase] = await waiting(1);
  expect(phrase!.data.input).toMatchObject({ from: 0, to: 1.5 * RATE });
  expect(memos.talking("idea")).toMatchObject({ isReady: true, waiting: 1 });

  // He starts again before the microphone is done, and nothing of either is lost or mixed up.
  await memos.listen("idea");
  hear(voice(1));
  memos.stop();
  const late = hear;
  await memos.listen("idea");
  late(voice(1));
  hear(voice(0.8));
  memos.stop();
  closed();
  const lengths = (await waiting(3)).map(({ data }) => Number(data.input.to) / RATE);
  expect(lengths).toEqual([1.5, 1, 0.8]);
});

/** Takes the sound from one byte on off this device. */
async function dropFrom(byte: number): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve) => {
    const asked = indexedDB.open(`memos:${database}`);
    asked.onsuccess = () => resolve(asked.result);
  });
  const store = db.transaction("parts", "readwrite").objectStore("parts");
  await new Promise<void>((resolve) => {
    const asked = store.openCursor();
    asked.onsuccess = () => {
      const cursor = asked.result;
      if (!cursor) return resolve();
      if (cursor.value.at >= byte) cursor.delete();
      cursor.continue();
    };
  });
  db.close();
}

/** How many memos and how many pieces of sound this device still holds. */
async function left(): Promise<[number, number]> {
  const db = await new Promise<IDBDatabase>((resolve) => {
    const asked = indexedDB.open(`memos:${database}`);
    asked.onsuccess = () => resolve(asked.result);
  });
  const count = (name: string) => new Promise<number>((resolve) => {
    const asked = db.transaction(name).objectStore(name).count();
    asked.onsuccess = () => resolve(asked.result);
  });
  const counts: [number, number] = [await count("memos"), await count("parts")];
  db.close();
  return counts;
}
