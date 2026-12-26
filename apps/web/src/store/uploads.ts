import { hashFile } from "../media/hash";
import { productAt } from "../products/products";
import { type DataOf, type EntityOf, newId, ranksBetween, type Recipe } from "../protocol";
import { RequestError } from "./api";
import type { Disk, Upload, UploadGoal } from "./disk";
import type { Transaction } from "./changes";
import { settled } from "./settled";
import type { Store } from "./store";

const AT_ONCE = 2;
/** Time to say "keep the sound" before a clip leaves without it. */
const SOUND_CHOICE_MS = 7000;
/** The asset usually follows its last byte within a frame or two. */
const ARRIVAL_MS = 10_000;
const PICTURES_KEPT = 60;
/** Who made a take that is a file of his own. */
const DROPPED = "upload";
/** On a file that is a product's icon and nothing else. It isn't cleared, so no film can go out with it. The icon job writes the same. */
export const ICON_NOTE = "An app icon, to find this product by. Not for films.";
const droppedRecipe = (name: string): Recipe => ({ provider: DROPPED, model: "", prompt: name, params: {}, referenceAssetIds: [] });

/** A file on its way in. `asking` waits for a word about its sound. */
export type Incoming = {
  id: string;
  name: string;
  mime: string;
  projectId: string | null;
  goal: UploadGoal;
  silentOnly: boolean;
  phase: "waiting" | "asking" | "reading" | "sending" | "arriving";
  /** Of the phase it is in, from 0 to 1. */
  fraction: number;
  /** The file itself, for showing it before the studio has it. */
  picture: string;
  assetId?: string;
};

export type NewFile = { projectId: string | null; silentOnly: boolean; goal: UploadGoal; /** Private for what belongs to something private. The studio's when it isn't said. */ workspace?: Upload["workspace"]; mayAsk?: boolean; /** What is already known about it, such as a frame of a clip that is cleared. */ rights?: DataOf<"asset">["rights"]; madeFrom?: string[]; onStored?: (assetId: string) => void };

/**
 * Files the director added. Each is on disk before it is sent, so closing the app mid-upload loses nothing
 * and the next launch goes on from the last part that arrived.
 */
export class Uploads {
  private queue: Upload[] = [];
  private shown: readonly Incoming[] = [];
  private readonly busy = new Map<string, AbortController>();
  private readonly pictures = new Map<string, string>();
  private readonly stored = new Map<string, (assetId: string) => void>();
  private readonly listeners = new Set<() => void>();
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  /** Files for a project the studio has not heard of yet. It would turn them away. */
  private early: ReadonlySet<string> = new Set();

  constructor(
    private readonly store: Store,
    private readonly disk: Disk | null,
  ) {
    store.subscribe(() => {
      if (this.queue.some((each) => this.early.has(each.id) && !this.isEarly(each))) void this.run();
    });
  }

  private isEarly = ({ projectId }: Upload): boolean => projectId !== null && !this.store.replica.serverCopy(projectId);

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Everything on its way, newest first. The same array comes back until something moves. */
  incoming = (): readonly Incoming[] => this.shown;

  restore(saved: readonly Upload[]): void {
    this.queue = [...saved];
    this.shown = saved.map((upload) => this.describe(upload)).reverse();
  }

  /** Files on their way into a project, for showing them before they arrive. */
  waitingFor(projectId: string | null): readonly Upload[] {
    return this.queue.filter((upload) => upload.projectId === projectId);
  }

  /** A stored file's own bytes, if it was added in this session. It covers the wait for a poster. */
  localPicture(assetId: string): string | undefined {
    return this.pictures.get(assetId);
  }

  /** Adds a file to a project's references. */
  attach(projectId: string, file: File, silentOnly: boolean): Promise<void> {
    return this.add([file], { projectId, silentOnly, goal: { to: "references" } });
  }

  async add(files: readonly File[], { projectId, silentOnly, goal, workspace = "studio", mayAsk = false, rights, madeFrom, onStored }: NewFile): Promise<void> {
    // A second picture for one place takes over from the first, however far that one got.
    this.clear(goal);
    const added = files.map(
      (file): Upload => ({
        id: newId(),
        changeId: newId(),
        projectId,
        name: file.name || "Pasted file",
        mime: file.type || "application/octet-stream",
        blob: file,
        silentOnly,
        workspace,
        goal,
        ...(goal.to === "entity" && goal.markPhoto && { photoChangeId: newId() }),
        ...(rights && { rights }),
        ...(madeFrom && { madeFrom }),
        ...(mayAsk && silentOnly && { askUntil: Date.now() + SOUND_CHOICE_MS }),
      }),
    );
    this.queue.push(...added);
    if (onStored) for (const { id } of added) this.stored.set(id, onStored);
    this.shown = [...added.map((upload) => this.describe(upload)), ...this.shown];
    this.tell();
    await Promise.all(added.map((upload) => this.remember(upload)));
    void this.run();
  }

  /** One click, before or while it is sent. */
  keepSound(id: string): void {
    const upload = this.queue.find((each) => each.id === id);
    if (!upload?.silentOnly) return;
    upload.silentOnly = false;
    delete upload.askUntil;
    this.busy.get(id)?.abort();
    this.show(upload, { silentOnly: false, phase: "waiting", fraction: 0 });
    void this.remember(upload);
    void this.run();
  }

  /** Stops what is on its way to a place that holds one picture. He wants something else there now. */
  clear(place: UploadGoal): void {
    const older = this.queue.filter((each) => each.goal && this.isSamePlace(each.goal, place));
    for (const { id } of older) this.cancel(id);
  }

  private isSamePlace(one: UploadGoal, other: UploadGoal): boolean {
    if (one.to === "frame" && other.to === "frame") return one.sceneId === other.sceneId;
    if (one.to === "picture" && other.to === "picture") return one.cutId === other.cutId;
    if (one.to === "note" && other.to === "note") return one.id === other.id;
    // A product has one icon, whichever version of its kit he was on.
    const productOf = (id: string) => productAt(this.store, id)?.id ?? id;
    return one.to === "icon" && other.to === "icon" && productOf(one.id) === productOf(other.id);
  }

  cancel(id: string): void {
    this.busy.get(id)?.abort();
    void this.forget(id);
  }

  /** Sends what is waiting. Safe to call at any time, such as when the connection comes back. */
  async run(): Promise<void> {
    clearTimeout(this.wakeTimer);
    const lanes: Promise<void>[] = [];
    this.early = new Set(this.queue.filter(this.isEarly).map(({ id }) => id));
    while (this.busy.size < AT_ONCE) {
      const next = this.queue.find((each) => !this.busy.has(each.id) && !this.early.has(each.id) && !((each.askUntil ?? 0) > Date.now()));
      if (!next) break;
      lanes.push(this.carry(next));
    }
    const asking = this.queue.flatMap((each) => (each.askUntil && each.askUntil > Date.now() ? [each.askUntil] : []));
    if (asking.length > 0) this.wakeTimer = setTimeout(() => void this.run(), Math.min(...asking) - Date.now() + 20);
    await Promise.all(lanes);
  }

  /** A private window may refuse to store a file. It still goes up. It just would not survive a reload. */
  private async remember(upload: Upload): Promise<void> {
    await this.disk?.saveUpload(upload).catch(() => undefined);
  }

  private async carry(upload: Upload): Promise<void> {
    const line = new AbortController();
    this.busy.set(upload.id, line);
    let goOn = true;
    try {
      const assetId = await this.send(upload, line.signal);
      line.signal.throwIfAborted();
      await this.deliver(upload, assetId);
    } catch (error) {
      if (error instanceof RequestError && [400, 413, 415, 422].includes(error.status)) {
        this.store.say(`${upload.name} was not added. ${error.message}`);
        if (upload.goal?.to === "note") (await import("../cards/keep")).dropPicture(upload.goal.about, upload.goal.id, `Your picture couldn’t be used. ${error.message}`);
        await this.forget(upload.id);
      } else if (!line.signal.aborted) {
        // Still on disk. The next connection tries again.
        goOn = false;
        this.show(upload, { phase: "waiting", fraction: 0 });
      }
    } finally {
      this.busy.delete(upload.id);
    }
    if (goOn) await this.run();
  }

  private async send(upload: Upload, signal: AbortSignal): Promise<string> {
    const { blob, name, projectId, workspace, silentOnly, mime, rights, madeFrom } = upload;
    if (!upload.sha256) {
      this.show(upload, { phase: "reading", fraction: 0 });
      upload.sha256 = await hashFile(blob, (fraction) => !signal.aborted && this.show(upload, { fraction }));
      signal.throwIfAborted();
      // Equal files are stored once, so this one may turn out to be a file he has.
      if (this.store.list("asset").some(({ data }) => data.sha256 === upload.sha256)) upload.isKnown = true;
      await this.remember(upload);
    }
    // A file for a project he made a moment ago would be refused.
    if (projectId) await settled(this.store, () => !this.store.isUnsent(projectId));
    this.show(upload, { phase: "sending", fraction: 0 });
    const request = { sha256: upload.sha256, name, mime, workspace, silentOnly, ...(projectId && { projectId }), ...(rights && { rights }), ...(madeFrom && { madeFrom }) };
    const onMissing = async () => {
      upload.isNew = true;
      await this.remember(upload);
    };
    const assetId = await this.store.api.upload(blob, request, { signal, onMissing, onProgress: (fraction) => this.show(upload, { fraction }) });
    // This device may not have heard of every file when it looked.
    if (!upload.isNew) upload.isKnown = true;
    return assetId;
  }

  /** The file is in. Puts it where it was headed. */
  private async deliver(upload: Upload, assetId: string): Promise<void> {
    this.keepPicture(assetId, upload);
    this.show(upload, { phase: "arriving", fraction: 1, assetId });
    const { goal = { to: "references" }, projectId, name, id, changeId } = upload;
    if (goal.to === "library") {
      await this.arrival(assetId);
      this.stored.get(id)?.(assetId);
    }
    // The IDs were made when the file was added, so a crash here cannot add it twice.
    else if (goal.to === "references" && projectId) {
      const data = { assetId, title: name, borrow: "" };
      this.store.change(`Attach ${name}`, (tx) => tx.create("reference", { id, projectId, data }), changeId);
    } else if (goal.to === "frame") {
      await this.arrival(assetId);
      if (upload.mime.startsWith("video/")) this.placeClip(upload, goal.sceneId, assetId);
      else this.placePicture(upload, goal.sceneId, assetId);
    } else if (goal.to === "picture") {
      await this.arrival(assetId);
      // Only a picture project needs it, so it isn't part of the first load.
      const { putPicture } = await import("../images/put-picture");
      // He may have thought better of it since.
      await putPicture(this.store, goal.cutId, assetId, { changeId, isWanted: () => this.queue.includes(upload) });
    } else if (goal.to === "entity") {
      if (goal.markPhoto && !upload.isKnown) {
        await this.arrival(assetId);
        if (!this.queue.includes(upload)) return;
        // Nobody gets it unmarked. It stays on disk, and the next connection tries again.
        if (!this.store.get("asset", assetId)) throw new Error("The file isn’t on this device yet.");
        this.store.markPhoto(assetId, upload.photoChangeId ?? newId());
      }
      this.addTo(goal, assetId, changeId);
      const onStored = this.stored.get(id);
      if (onStored) await this.arrival(assetId);
      onStored?.(assetId);
    } else if (goal.to === "note") {
      await this.arrival(assetId);
      const { bringPicture } = await import("../cards/keep");
      if (!this.queue.includes(upload)) return;
      // It may show a real person, and then it is only ever something to look at while drawing.
      if (!upload.isKnown) this.store.markPhoto(assetId, changeId);
      bringPicture(goal.about, goal.id, assetId);
    } else if (goal.to === "icon") {
      await this.arrival(assetId);
      // The kit may have a newer version by now, and he may have chosen another picture since.
      const kit = productAt(this.store, goal.id)?.kit;
      if (kit && this.queue.includes(upload))
        this.store.change(`Give ${kit.data.name} a logo`, (tx) => {
          tx.patch("brand", kit.id, { iconAssetId: assetId });
          // A file he had before is more than an icon, and what he wrote about it stays.
          if (!upload.isKnown) tx.patch("asset", assetId, { rightsNote: ICON_NOTE });
        }, changeId);
    }
    await this.store.saved();
    // With no room to write down where it went, the file stays, and the next start puts it there again.
    await this.forget(id, !this.store.durable);
  }

  /**
   * A picture for the scene. Where he had dropped a file of his own on a shot before, the picture is the
   * next take there, and picked. The shot would go on playing what it had, and the scene's picture is
   * only what shows without a take.
   */
  private placePicture({ id, changeId, name }: Upload, sceneId: string, assetId: string): void {
    const { store } = this;
    const projectId = store.get("scene", sceneId)?.projectId;
    if (!projectId || store.get("take", id)) return;
    const isDropped = ({ data }: EntityOf<"shot">) => store.get("take", data.pickedTakeId)?.data.recipe.provider === DROPPED;
    const [shot] = store.list("shot", projectId).filter((each) => each.data.sceneId === sceneId && isDropped(each));
    store.change("Set picture", (tx) => {
      tx.patch("scene", sceneId, { frameAssetId: assetId });
      if (!shot) return;
      tx.create("take", { id, projectId, data: { shotId: shot.id, number: this.nextTake(projectId, shot.id), assetId, recipe: droppedRecipe(name), status: "picked" } });
      this.pickInstead(tx, shot, id);
    }, changeId);
  }

  /** The take he had picked is one to choose from again. */
  private pickInstead(tx: Transaction, shot: EntityOf<"shot">, takeId: string): void {
    const before = this.store.get("take", shot.data.pickedTakeId);
    if (before?.data.status === "picked") tx.patch("take", before.id, { status: "ready" });
    tx.patch("shot", shot.id, { pickedTakeId: takeId });
  }

  private nextTake(projectId: string, shotId: string): number {
    return Math.max(0, ...this.store.list("take", projectId).flatMap(({ data }) => (data.shotId === shotId ? [data.number] : []))) + 1;
  }

  /** A clip he has is a take like any other, picked, of a shot that covers the scene. */
  private placeClip({ id, changeId, name }: Upload, sceneId: string, assetId: string): void {
    const { store } = this;
    const projectId = store.get("scene", sceneId)?.projectId;
    if (!projectId || store.get("take", id)) return;
    const beatIds = store.list("beat", projectId).flatMap((beat) => (beat.data.sceneId === sceneId ? [beat.id] : []));
    const shots = store.list("shot", projectId).filter(({ data }) => data.sceneId === sceneId);
    const [shot] = shots.filter(({ data }) => beatIds.every((each) => data.beatIds.includes(each)));
    const asset = store.get("asset", assetId)?.data;
    const fps = store.get("project", projectId)?.data.fps ?? 24;
    store.change("Set clip", (tx) => {
      const shotId = shot?.id ?? tx.create("shot", {
        projectId,
        data: {
          sceneId, beatIds, title: "", camera: "", prompt: "", characterIds: [], params: {}, pickedTakeId: id,
          order: ranksBetween(null, shots[0]?.data.order ?? null, 1)[0] ?? "a0",
          frames: Math.max(1, Math.round(((asset?.durationMs ?? 1000) * fps) / 1000)),
        },
      });
      tx.create("take", { id, projectId, data: { shotId, number: this.nextTake(projectId, shotId), assetId, recipe: droppedRecipe(name), status: "picked" } });
      if (shot) this.pickInstead(tx, shot, id);
    }, changeId);
  }

  private addTo({ kind, id }: Extract<UploadGoal, { to: "entity" }>, assetId: string, changeId: string): void {
    const entity = this.store.get(kind, id);
    if (!entity || entity.data.referenceAssetIds.includes(assetId)) return;
    const referenceAssetIds = [...entity.data.referenceAssetIds, assetId];
    this.store.change(`Add a file to ${entity.data.name || "this"}`, (tx) => tx.patch(kind, id, { referenceAssetIds }), changeId);
  }

  /** Holds the tile until the real one can take its place. */
  private arrival(assetId: string): Promise<void> {
    if (this.store.get("asset", assetId)) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        stop();
        resolve();
      };
      const timer = setTimeout(done, ARRIVAL_MS);
      const stop = this.store.subscribe(() => this.store.get("asset", assetId) && done());
    });
  }

  private async forget(id: string, staysOnDisk = false): Promise<void> {
    this.stored.delete(id);
    this.queue = this.queue.filter((each) => each.id !== id);
    const gone = this.shown.find((each) => each.id === id);
    if (gone && ![...this.pictures.values()].includes(gone.picture)) release(gone.picture);
    this.shown = this.shown.filter((each) => each.id !== id);
    this.tell();
    if (!staysOnDisk) await this.disk?.removeUpload(id);
  }

  private keepPicture(assetId: string, { id }: Upload): void {
    const picture = this.shown.find((each) => each.id === id)?.picture;
    if (!picture) return;
    this.pictures.set(assetId, picture);
    const [oldest] = this.pictures;
    if (oldest && this.pictures.size > PICTURES_KEPT) {
      this.pictures.delete(oldest[0]);
      release(oldest[1]);
    }
  }

  private describe({ id, name, mime, projectId, silentOnly, blob, askUntil, goal = { to: "references" } }: Upload): Incoming {
    const picture = typeof URL.createObjectURL === "function" ? URL.createObjectURL(blob) : "";
    return { id, name, mime, projectId, silentOnly, goal, picture, fraction: 0, phase: askUntil ? "asking" : "waiting" };
  }

  private show({ id }: Upload, update: Partial<Incoming>): void {
    this.shown = this.shown.map((each) => (each.id === id ? { ...each, ...update } : each));
    this.tell();
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

const release = (picture: string) => picture && URL.revokeObjectURL(picture);

/** A personal clip loses its sound unless the director keeps it. In a meme the sound is often the joke. */
export const losesSound = (file: File, project: Pick<DataOf<"project">, "type"> | undefined): boolean =>
  file.type.startsWith("video/") && project?.type !== "meme";
