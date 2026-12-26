/**
 * Two devices of the director and one studio, in random orders: they type, cut, undo and lose the line, a page
 * dies at the worst moment, and the studio comes back from an old backup. `tear` looks after every step whether a
 * word went that nobody decided to let go.
 *
 * The store, its outbox, the merge, IndexedDB and the journal are the real ones. The studio is `FakeStudio`, and
 * the time is `tear`'s. `docs/simulations.md` says how to run it.
 */
import "fake-indexeddb/auto";
import { assert, type Choice, choice, host, test, type VirtualHostClock } from "@anomaly/tear/mbt";
import type { DataOf, ScenePrevis, Section } from "../protocol";
import { FakeStudio } from "../test/studio";
import { Api } from "./api";
import { Disk } from "./disk";
import { wordsIn } from "./held";
import type { Outbox } from "./outbox";
import { Store } from "./store";

type Who = 0 | 1;

type Act =
  /** One more word at the end of a line, or of the last one that was added. */
  | { op: "type"; who: Who; line: 0 | 1 | "added" }
  /** He stops typing for a moment, so what he wrote can go. */
  | { op: "pause"; who: Who }
  /** A new title on the card that only this device works on, or on the one that both do. */
  | { op: "cut"; who: Who; card: "own" | "both" }
  /** Another lens on the scene in 3D, which both can turn. */
  | { op: "turn"; who: Who }
  /** The worker has filmed the scene as the studio knows it, and puts the clip on it. */
  | { op: "film" }
  | { op: "add"; who: Who }
  /** The last line that was added goes, whoever added it. */
  | { op: "drop"; who: Who }
  | { op: "undo"; who: Who }
  /** He says which of two versions stays. */
  | { op: "choose"; who: Who; mine: boolean }
  | { op: "offline"; who: Who }
  | { op: "online"; who: Who }
  /** The studio takes the next change, and its answer never comes. */
  | { op: "loseAnswer"; who: Who }
  /** IndexedDB doesn't get to any write until the page dies or everything settles. */
  | { op: "diskStalls"; who: Who }
  /** The page dies and is opened again, with what only its journal had or with what only its disk had. */
  | { op: "crash"; who: Who; keeps: "journal" | "disk" }
  /** The studio comes back from a backup that is this many changes old. */
  | { op: "restore"; back: number }
  /** Everything works again, for long enough. */
  | { op: "settle" };

/** What goes wrong on purpose, to see that it is found. The first is what ALM did before it had recoveries. */
const BUGS = {
  wipe: "wipe-on-restore",
  journal: "drop-the-journal",
  cut: "last-cut-wins",
  shot: "last-shot-wins",
  resend: "new-id-on-resend",
  deleted: "deleted-is-deleted",
} as const;

const PROJECT = "p1";
const SCENE = "s1";
const LINES = ["b0", "b1"] as const;
const CUT = "c1";
const OWN = ["a", "b"] as const;
const BOTH = "c";
const A_MOMENT = 50;
const LONG = 20_000;

const inSpace = (lens: number): ScenePrevis => ({ mode: "previs-3d", spec: { version: 1, shot: { width: 640, height: 360, fps: 24, frames: 48, framing: { lens } }, assets: [] } });
const lensOf = (scene: DataOf<"scene"> | undefined): number | undefined => scene?.previs?.spec.shot.framing?.lens;
const card = (id: string): Section => ({ id, type: "card", frames: 48, template: "title", text: { title: "" } });
const beat = (order: string, line = "") => ({ sceneId: SCENE, order, line, action: "", advance: { type: "auto" as const }, gapFrames: 0, alternates: [] });

/** As much of localStorage as the store uses. Its keys are its own, as in a browser. */
const storage: Record<string, string> = Object.create({
  getItem: (key: string) => storage[key] ?? null,
  setItem: (key: string, value: string) => void (storage[key] = value),
  removeItem: (key: string) => void delete storage[key],
});
Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });

/** Databases whose writes wait, and what waits. */
const stalled = new Map<string, (() => void)[]>();
const write = Disk.prototype.write;
Disk.prototype.write = async function (this: Disk, batch) {
  const { name } = Reflect.get(this, "db") as IDBDatabase;
  const waiting = stalled.get(name);
  if (waiting) await new Promise<void>((go) => waiting.push(go));
  return write.call(this, batch);
};
const { comeBack } = Store.prototype;

class Device {
  store!: Store;
  isOnline = true;
  losesAnswer = false;
  /** What he was shown each time he used the other version. Cmd+Z after that puts his own over it again. */
  readonly used: string[][] = [];
  private line = new AbortController();

  constructor(
    private readonly room: Room,
    readonly database: string,
  ) {}

  async open(): Promise<void> {
    this.store = await Store.open({ database: this.database, api: new Api(this.fetch), pauseMs: 600_000 });
    this.store.start();
  }

  private readonly fetch = async (path: string, init: RequestInit = {}): Promise<Response> => {
    if (!this.isOnline) throw new TypeError("offline");
    if (path === "/api/events") return this.room.studio.fetch(path, { ...init, signal: AbortSignal.any([this.line.signal, ...(init.signal ? [init.signal] : [])]) });
    const answer = await this.room.studio.fetch(path, { ...init, ...(typeof init.body === "string" && { body: this.room.spoil(init.body) }) });
    if (!this.losesAnswer || init.method !== "POST") return answer;
    this.losesAnswer = false;
    throw new TypeError("The line went dead.");
  };

  hangUp(): void {
    this.isOnline = false;
    this.line.abort();
    this.line = new AbortController();
  }

  get isStalled(): boolean {
    return stalled.has(this.database);
  }

  stall(): void {
    stalled.set(this.database, []);
  }

  goOn(): void {
    const waiting = stalled.get(this.database);
    stalled.delete(this.database);
    for (const go of waiting ?? []) go();
  }

  /** Nothing of the old page runs on. What had not reached the disk never does. */
  async crash(keeps: "journal" | "disk"): Promise<void> {
    if (keeps === "disk") await this.store.saved();
    this.store.close();
    stalled.delete(this.database);
    if (keeps === "disk" || this.room.bug === BUGS.journal) for (const key of Object.keys(storage)) if (key.includes(this.database)) delete storage[key];
    this.losesAnswer = false;
    await this.open();
  }

  lineOf = (id: string): string => this.store.get("beat", id)?.data.line ?? "";

  /** The last line that was added, on whichever device. */
  get added(): string | undefined {
    const ids = this.store.list("beat", PROJECT).flatMap(({ id }) => (id.startsWith("n") ? [Number(id.slice(1))] : []));
    return ids.length > 0 ? `n${Math.max(...ids)}` : undefined;
  }

  /** Every word he can see here or is asked about. */
  get sight(): string {
    const cards = cardsOf(this.store.get("cut", CUT)?.data);
    return [...this.store.list("beat", PROJECT).map(({ data }) => data.line), ...Object.values(cards), ...this.held].join(" ");
  }

  /** Words on their way out. When a page died before its disk had the line they are in, they show only once that is here again. */
  get unsent(): string[] {
    const { waiting } = Reflect.get(this.store, "outbox") as Outbox;
    return waiting.flatMap(({ ops }) => wordsIn(ops));
  }

  get held(): string[] {
    return this.store.lostEdits().flatMap(({ words }) => words);
  }

  /** Has the studio's word on everything, and nothing on its way there but what waits behind a decision of his. */
  get isSettled(): boolean {
    const { store, room } = this;
    return store.status === "live" && store.epoch === room.studio.epoch && store.cursor === room.studio.seq && (store.waitingCount === 0 || store.lostEdits().length > 0);
  }
}

const cardsOf = (cut: DataOf<"cut"> | undefined): Record<string, string> =>
  Object.fromEntries((cut?.sections ?? []).map((section) => [section.id, section.type === "card" ? (section.text.title ?? "") : ""]));

let rooms = 0;

class Room {
  studio = new FakeStudio();
  readonly devices: [Device, Device];
  /** Words that nobody has let go of. */
  readonly words = new Set<string>();
  /** The last title each device gave its own card, unless it was undone. */
  readonly own: [string | null, string | null] = [null, null];
  private isShared = false;
  /** The last lens and the last clip of the scene in 3D, and who turned it since everything had arrived. */
  private lens = 24;
  private clip: string | undefined;
  private readonly turners = new Set<Who>();
  /** An undo or an old backup may have taken any of it back, so until all has arrived nobody can say what it has to be. */
  private isAnyShot = false;
  /** What this trial got to. */
  readonly reached = new Set<string>();
  private seed = 0;
  private count = 0;
  private sent = 0;

  constructor(
    readonly clock: VirtualHostClock,
    readonly bug: string | undefined,
  ) {
    rooms += 1;
    this.devices = [new Device(this, `room-${rooms}-0`), new Device(this, `room-${rooms}-1`)];
    Store.prototype.comeBack =
      bug === BUGS.wipe
        ? async function (this: Store, found, { taken }) {
            this.take(found.now, { ...taken, reset: true });
          }
        : bug === BUGS.deleted
          ? async function (this: Store, ...found) {
              await comeBack.apply(this, found);
              for (const { changeId, why } of this.lostEdits()) if (why === "deleted") this.resolve(changeId, "theirs");
            }
          : comeBack;
  }

  async open(): Promise<this> {
    for (const key of Object.keys(storage)) delete storage[key];
    const make = (kind: string, id: string, data: object) => ({ op: "create" as const, kind, id, projectId: kind === "project" ? null : PROJECT, data: { ...data } });
    await this.studio.write({
      label: "Seed",
      ops: [
        make("project", PROJECT, { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }),
        make("scene", SCENE, { order: "a0", title: "The tree", status: "open", action: "", sound: "", previs: inSpace(24) }),
        ...LINES.map((id, index) => make("beat", id, beat(`a${index}`))),
        make("cut", CUT, { name: "Cut 01", number: 1, status: "draft", basis: {}, format: { width: 1920, height: 1080, fps: 24 }, sections: [...OWN, BOTH].map(card), mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -16 } }),
      ],
    });
    this.seed = this.studio.seq;
    for (const device of this.devices) await device.open();
    await this.clock.advanceMs(LONG);
    assert(this.devices.every((device) => device.isSettled), "the-simulation-works", "a device never got the film");
    return this;
  }

  /** What a broken page would send. */
  spoil(body: string): string {
    const change = JSON.parse(body) as { id?: string; ops?: { op: string; id: string; baseRev?: number }[] };
    this.sent += 1;
    if (this.bug === BUGS.resend && change.ops) change.id = `${change.id}/${this.sent}`;
    if (this.bug === BUGS.cut) for (const op of change.ops ?? []) if (op.op === "patch" && op.id === CUT) op.baseRev = this.studio.entities.get(CUT)?.rev ?? 0;
    if (this.bug === BUGS.shot) for (const op of change.ops ?? []) if (op.op === "patch" && op.id === SCENE) op.baseRev = this.studio.entities.get(SCENE)?.rev ?? 0;
    return JSON.stringify(change);
  }

  private newWord(): string {
    this.count += 1;
    const word = `w${this.count}.`;
    this.words.add(word);
    return word;
  }

  async act(action: Act): Promise<string> {
    const said = await this.carryOut(action);
    if (action.op !== "settle") await this.clock.advanceMs(A_MOMENT);
    return said;
  }

  private async carryOut(action: Act): Promise<string> {
    if (action.op === "settle") return this.settle();
    if (action.op === "film") return this.film();
    if (action.op === "restore") {
      this.isAnyShot = true;
      this.studio.restore(Math.max(this.seed, this.studio.seq - action.back));
      return `back at ${this.studio.seq}`;
    }
    const { who } = action;
    const device = this.devices[who];
    const { store } = device;
    if (action.op === "type") {
      const id = action.line === "added" ? device.added : LINES[action.line];
      if (id === undefined) return "no line";
      const shown = device.lineOf(id);
      const word = this.newWord();
      store.edit("beat", id, "line", `${shown} ${word}`.trim(), shown);
      return device.lineOf(id);
    }
    if (action.op === "pause") store.endBurst();
    if (action.op === "cut") this.giveTitle(who, action.card);
    if (action.op === "turn") this.turn(who);
    if (action.op === "add") {
      const word = this.newWord();
      store.change("Add a line", (tx) => tx.create("beat", { id: `n${this.count}`, projectId: PROJECT, data: beat(`b${this.count}`, word) }));
      return word;
    }
    if (action.op === "drop") {
      const id = device.added;
      if (id !== undefined) this.decide(device, () => void store.change("Cut a line", (tx) => tx.delete(id)));
    }
    if (action.op === "undo") {
      this.isAnyShot = true;
      const asked = device.held;
      const step = this.decide(device, () => store.undo());
      // What this step wrote goes, also when its line isn't here again yet and nothing of it shows.
      const wrote = (step?.ops ?? []).flatMap((op) => {
        if (op.op !== "patch") return [];
        const old = wordsIn([{ ...op, patch: op.before }]).join(" ").split(" ");
        return wordsIn([op]).join(" ").split(" ").filter((word) => !old.includes(word));
      });
      this.letGo(device, wrote);
      if (step?.label === "Use the other version") this.letGo(device, device.used.pop() ?? []);
      // He took back what he was asked about, though an earlier undo of it may still show it for a moment.
      const still = device.held.join(" ").split(" ");
      for (const word of asked.join(" ").split(" ")) if (!still.includes(word)) this.words.delete(word);
    }
    if (action.op === "choose") {
      const [edit] = store.lostEdits();
      this.decide(device, () => store.resolve(edit?.changeId ?? "", action.mine ? "yours" : "theirs"));
      // An undo of the other one may still be on its way, and show it for a moment. He said that it can go.
      const [mine, theirs] = [(edit?.words ?? []).join(" ").split(" "), (edit?.theirs ?? "").split(" ")];
      // When his is to delete something, he is told which words of others go with it.
      const alsoGoes = (edit?.alsoGoes ?? []).join(" ").split(" ");
      const [stays, goes] = action.mine ? [mine, [...theirs, ...alsoGoes]] : [theirs, mine];
      for (const word of goes) if (!stays.includes(word)) this.words.delete(word);
      if (!action.mine) device.used.push(theirs);
      // He chose what is on the other device's card too, so from here on both have worked on every card.
      if (edit?.id === CUT) this.shareCards();
    }
    if (action.op === "offline") device.hangUp();
    if (action.op === "online") device.isOnline = true;
    if (action.op === "loseAnswer") device.losesAnswer = true;
    if (action.op === "diskStalls") device.stall();
    if (action.op === "crash") {
      await device.crash(action.keeps);
      this.reached.add("crashed");
    }
    return store.status;
  }

  private giveTitle(who: Who, which: "own" | "both"): void {
    const { store } = this.devices[who];
    const cut = store.get("cut", CUT);
    if (!cut) return;
    const id = which === "own" ? OWN[who] : BOTH;
    const title = this.newWord();
    // Whatever was there goes, because he writes over it. On the card of both, the last one to arrive stays.
    if (which === "both" || this.isShared) this.words.delete(title);
    else {
      this.words.delete(this.own[who] ?? "");
      this.own[who] = title;
    }
    const sections = cut.data.sections.map((section): Section => (section.id === id && section.type === "card" ? { ...section, text: { ...section.text, title } } : section));
    store.change("Write a card", (tx) => tx.patch("cut", CUT, { sections }));
  }

  private turn(who: Who): void {
    const { store } = this.devices[who];
    const previs = store.get("scene", SCENE)?.data.previs;
    if (!previs) return;
    this.count += 1;
    // No lens comes twice, so everybody knows whose it is.
    const value = 24 + this.count / 1000;
    store.change("Change the lens", (tx) => tx.patch("scene", SCENE, { previs: { ...previs, spec: inSpace(value).spec } }));
    this.lens = value;
    this.turners.add(who);
  }

  private async film(): Promise<string> {
    const { data, rev } = this.studio.entities.get(SCENE) ?? {};
    const { previs } = data as DataOf<"scene">;
    if (!previs) return "no shot";
    this.count += 1;
    const clip = `clip${this.count}`;
    await this.studio.write({ label: "Filmed a scene in 3D", ops: [{ op: "patch", id: SCENE, baseRev: rev ?? 0, patch: { previs: { ...previs, assetId: clip } } }] });
    this.clip = clip;
    this.reached.add("filmed");
    return clip;
  }

  /** A clip that lands takes nothing back that he turned, and what he turns takes no clip away. Nobody is asked about it either. */
  private checkShot(): void {
    const held = this.devices.flatMap(({ store }) => store.lostEdits());
    assert(this.studio.epoch > 0 || !held.some(({ id }) => id === SCENE), "shot-and-clip-both-stay", "he was asked about a clip");
    // What he turned waits until he has decided about something else.
    if (held.length > 0) return;
    const scene = this.studio.entities.get(SCENE)?.data as DataOf<"scene"> | undefined;
    const [lens, clip] = [lensOf(scene), scene?.previs?.assetId];
    // With both at it, the last one to arrive stays.
    assert(this.isAnyShot || clip === this.clip, "shot-and-clip-both-stay", `the clip is ${clip} and not ${this.clip}`);
    assert(this.isAnyShot || this.turners.size > 1 || lens === this.lens, "shot-and-clip-both-stay", `the lens is ${lens} and not ${this.lens}`);
    for (const { store } of this.devices) assert(lensOf(store.get("scene", SCENE)?.data) === lens, "both-see-the-same", `the studio has ${lens}`);
    [this.lens, this.clip, this.isAnyShot] = [lens ?? this.lens, clip, false];
    this.turners.clear();
  }

  private shareCards(): void {
    this.isShared = true;
    for (const title of this.own) this.words.delete(title ?? "");
    this.own.fill(null);
  }

  /** What goes from his sight on this device now is what he let go. What only the other one has, he hasn't decided about. */
  private decide<T>(device: Device, work: () => T): T {
    const before = device.sight.split(" ");
    const done = work();
    this.letGo(device, before);
    return done;
  }

  /** Of these words, those that he can't see on this device any more. */
  private letGo(device: Device, before: readonly string[]): void {
    const after = new Set(device.sight.split(" "));
    for (const word of before) if (!after.has(word)) this.words.delete(word);
    for (const who of [0, 1] as const) if (!this.words.has(this.own[who] ?? "")) this.own[who] = null;
  }

  get inStudio(): string {
    const lines = [...this.studio.entities.values()].flatMap((entity) => (entity.kind === "beat" && !entity.deleted ? [entity.data.line] : []));
    return [...lines, ...Object.values(this.studioCards)].join(" ");
  }

  get studioCards(): Record<string, string> {
    return cardsOf(this.studio.entities.get(CUT)?.data as DataOf<"cut"> | undefined);
  }

  /** Words that are nowhere any more, or that nobody would ever hear of. */
  lost(places: readonly string[]): string[] {
    const all = places.join(" ").split(" ");
    return [...this.words].filter((word) => !all.includes(word));
  }

  private async settle(): Promise<string> {
    for (const device of this.devices) {
      device.isOnline = true;
      device.losesAnswer = false;
      device.goOn();
      device.store.endBurst();
    }
    for (let tries = 0; tries < 20 && (tries < 3 || !this.devices.every((device) => device.isSettled)); tries += 1) await this.clock.advanceMs(LONG);
    for (const { store, isSettled } of this.devices) {
      assert(isSettled, "it-settles", `${store.status}, epoch ${store.epoch} of ${this.studio.epoch}, change ${store.cursor} of ${this.studio.seq}, ${store.waitingCount} waiting and ${store.lostEdits().length} held`);
    }
    // Now a word is in the studio or he is asked about it.
    const lost = this.lost([this.inStudio, ...this.devices.flatMap(({ store, sight }) => (store.lostEdits().length > 0 ? [sight] : []))]);
    assert(lost.length === 0, "typed-words-survive", `${lost.join(" ")} went and nobody was asked. The studio has: ${this.inStudio}`);
    for (const who of [0, 1] as const) {
      const title = this.own[who];
      const isAsked = this.devices.some(({ store, sight }) => store.lostEdits().length > 0 && title !== null && sight.split(" ").includes(title));
      assert(title === null || isAsked || this.studioCards[OWN[who]] === title, "cut-merge-keeps-both", `only device ${who} wrote on its card, last ${title}, and the cut has ${JSON.stringify(this.studioCards)}`);
    }
    this.checkShot();
    this.checkOnce();
    this.checkSaid();
    this.checkSame();
    this.reached.add("settled");
    if (this.devices.every(({ store }) => store.waitingCount === 0)) this.isShared = false;
    return `${this.studio.seq} changes, ${this.devices.map(({ store }) => store.lostEdits().length).join("+")} held`;
  }

  private checkOnce(): void {
    const { made } = this.studio;
    const twice = made.filter((id, index) => made.indexOf(id) !== index);
    const again = this.devices.flatMap(({ store }) => store.lostEdits().filter(({ message }) => message?.includes("already exists")));
    assert(twice.length === 0 && again.length === 0, "change-lands-once", `${twice.join(" ")} ${again.map(({ words }) => words).join(" ")} went out again after the studio had it`);
    for (const entity of this.studio.entities.values()) {
      const words = entity.kind === "beat" ? entity.data.line.split(" ").filter(Boolean) : [];
      assert(new Set(words).size === words.length, "change-lands-once", `a word is there twice: ${words.join(" ")}`);
    }
  }

  private checkSaid(): void {
    const { epoch } = this.studio;
    for (const { store } of this.devices) assert(epoch === 0 || store.recovery?.epoch === epoch, "restore-never-silent", `the studio came back ${epoch} times, and a page says ${store.recovery?.epoch ?? "nothing"}`);
  }

  private checkSame(): void {
    for (const { store } of this.devices) {
      if (store.lostEdits().length > 0) continue;
      const seen = Object.fromEntries(store.list("beat", PROJECT).map(({ id, data }) => [id, data.line]));
      const there = Object.fromEntries([...this.studio.entities.values()].flatMap((entity) => (entity.kind === "beat" && !entity.deleted ? [[entity.id, entity.data.line]] : [])));
      const [here, now] = [seen, there].map((lines) => JSON.stringify(Object.entries(lines).sort()));
      assert(here === now, "both-see-the-same", `the page shows ${here}, and the studio has ${now}`);
    }
  }

  close(): void {
    for (const { store, database } of this.devices) {
      stalled.delete(database);
      store.close();
    }
  }
}

const room = host<Room, Act, string, { studio: string; epoch: number; pages: string[] }>({
  clock: "virtual",
  open: (ctx) => {
    if (!ctx.clock) throw new Error("The simulation needs a clock of its own.");
    return new Room(ctx.clock, ctx.bug).open();
  },
  act: (app, action) => app.act(action),
  observe: ({ inStudio, studio, devices }) => ({ studio: inStudio, epoch: studio.epoch, pages: devices.map(({ sight }) => sight) }),
  close: (app) => app.close(),
});

export default test<Act, undefined, { room: typeof room }>({
  id: "outbox",
  description: "Two devices, bad lines, crashes and an old backup: no word goes that nobody let go",
  maxSteps: 30,
  bug: BUGS.wipe,
  hosts: { room },
  // How many trials in a hundred have to get to each. One that never does proves nothing about it.
  cover: { "came-back": 40, "asked-him": 15, crashed: 40, settled: 60, filmed: 40 },
  choices({ apps }): Choice<Act>[] {
    const { devices, studio } = apps.room;
    const each = ([0, 1] as const).flatMap((who): Choice<Act>[] => {
      const { store, isOnline, losesAnswer, isStalled } = devices[who];
      return [
        choice<Act>({ op: "type", who, line: 0 }, 4),
        choice<Act>({ op: "type", who, line: 1 }, 2),
        choice<Act>({ op: "pause", who }, 4),
        choice<Act>({ op: "cut", who, card: "own" }, 3),
        choice<Act>({ op: "cut", who, card: "both" }),
        choice<Act>({ op: "turn", who }, 2),
        choice<Act>({ op: "add", who }, 2),
        ...(devices[who].added ? [choice<Act>({ op: "type", who, line: "added" }, 3), choice<Act>({ op: "drop", who }, 1)] : []),
        choice<Act>({ op: "undo", who }, 2),
        choice<Act>({ op: isOnline ? "offline" : "online", who }, isOnline ? 2 : 3),
        ...(losesAnswer ? [] : [choice<Act>({ op: "loseAnswer", who }, 2)]),
        ...(isStalled ? [] : [choice<Act>({ op: "diskStalls", who }, 1), choice<Act>({ op: "crash", who, keeps: "disk" }, 1)]),
        choice<Act>({ op: "crash", who, keeps: "journal" }, isStalled ? 4 : 1),
        ...(store.lostEdits().length > 0 ? [choice<Act>({ op: "choose", who, mine: true }, 3), choice<Act>({ op: "choose", who, mine: false }, 2)] : []),
      ];
    });
    return [...each, choice<Act>({ op: "film" }, 3), ...(studio.seq > 1 ? [1, 3, 100].map((back) => choice<Act>({ op: "restore", back })) : []), choice<Act>({ op: "settle" }, 6)];
  },
  act: (w, action) => void w.hosts.room.send(action),
  check(w) {
    const { room: app } = w.apps as { room: Room };
    const pages = app.devices.flatMap((device) => [device.sight, ...device.unsent, ...LINES.map((id) => (device.store.replica.serverCopy(id)?.data as DataOf<"beat"> | undefined)?.line ?? ""), ...Object.values(cardsOf(device.store.replica.serverCopy(CUT)?.data as DataOf<"cut"> | undefined))]);
    const lost = app.lost([app.inStudio, ...pages]);
    assert(lost.length === 0, "typed-words-survive", `${lost.join(" ")} is on no page and not in the studio`);
    if (app.studio.epoch > 0) w.collect("came-back");
    if (app.devices.some(({ store }) => store.lostEdits().length > 0)) w.collect("asked-him");
    for (const label of app.reached) w.collect(label);
  },
});
