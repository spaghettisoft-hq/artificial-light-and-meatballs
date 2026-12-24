import * as z from "zod/mini";
import { redraw } from "../board/Draw";
import { isAllSaid, onTalking, openBox, settleWords, talkingNow, type Words } from "../memo";
import { kitOf } from "../kit/kit-of";
import { describeLimits } from "../kit/limits";
import { newId } from "../protocol";
import { drawingOf, hasPictureInIt } from "../production/drawing";
import { canRedraw, drawingNews } from "../production/stills";
import type { Store } from "../store";
import { hasLocks } from "../store/journal";
import { keepLocal, readLocal } from "../store/local";
import { type Beat, beatsOf, isLocked, type Scene, scenesOf, shotsOf } from "../story/read";
import { setStatus } from "../story/scenes";
import { apply, isAsShown, type Ours, remember, type Shown, shownNow } from "./apply";
import { askAbout, asksForWeb, changesIn, NO_WEB } from "./changes";
import { changeNote, clearNote, hear, noteOn, onNotes, openOf, scenesWithNotes } from "./keep";
import { type Answer, type CardNote, clock, isBringing, isWish, lastSaid, listOf, standingOf, withAnswer, withHeard, wishOf, YES } from "./note";
import { Listening, type Said, type Written } from "./listen";
import { dropLost } from "./pictures";
import { askForRecast, filmsWithRecasts, recast } from "./recast";
import { type Card, comingWork, failedWish, stackOf } from "./stack";
import { hasOldVoice, voicesIn } from "./voices";
import { takeWay } from "./ways";

/** The box his words about a scene go to. */
export const boxOf = (sceneId: string): string => `card:${sceneId}`;

const LATER = "alm.later.";
const later = z.record(z.string(), z.number());

/** A rough voice is made in a second or two. */
const VOICE_MS = 10_000;
/**
 * Listens while he goes through the scenes of a film. It asks the crew about each thing he says, writes what
 * comes back into the script, and decides what becomes of a scene he has gone on from. It outlives the page
 * of cards, so nothing he said waits for him to come back.
 */
export class Cards {
  private readonly listening: Listening<Shown>;
  private readonly boxes = new Map<string, () => void>();
  /** Texts that answers wrote, by the line and its field. What differs from these he wrote himself. */
  private readonly ours: Ours = new Map();
  private isLooking = false;
  /** He goes through a film in one window. Another one that has it open says so, and can take over. */
  private turn: "here" | "elsewhere" | undefined = hasLocks() ? undefined : "here";
  /** Scenes whose Ready waits for a voice, and since when. */
  private readonly waitsSince = new Map<string, number>();
  /** Scenes he said yes to, until that is on this device. */
  private readonly saving = new Set<string>();
  /** Scenes he has gone on from, and nobody knows yet what becomes of them. */
  private readonly left = new Set<string>();
  private readonly stops: readonly (() => void)[];
  private release: () => void = () => undefined;
  private readonly voicesAsked = new Set<string>();
  /** What he had made again since this page opened, the last one at the end, and how the scene was before. */
  private readonly made: { sceneId: string; note: CardNote; shown: ReturnType<typeof drawingOf>; at: number }[] = [];
  /** Lines of the scene in front of him that sound new. The card plays them once their voice is there. */
  toHear: { sceneId: string; beatIds: string[] } | undefined;

  constructor(
    private readonly store: Store,
    readonly projectId: string,
  ) {
    this.listening = new Listening(store, projectId, {
      shown: (id) => {
        const scene = store.get("scene", id);
        return scene && shownNow(store, scene);
      },
      prompt: (id, shown, said) => this.promptFor(id, shown, said),
      read: (id, reply, shown) => this.read(id, reply, shown),
      isWriting,
      again: this.look,
    });
    // He is out of a line, and what waited for that can be written.
    const onOut = () => queueMicrotask(this.look);
    document.addEventListener("focusout", onOut);
    this.stops = [
      store.subscribe(this.look),
      onNotes(this.look),
      // His last words about a scene come after he has left it, or there were none.
      onTalking(() => this.left.forEach((sceneId) => this.settle(sceneId))),
      () => document.removeEventListener("focusout", onOut),
    ];
    this.takeTurn({ ifAvailable: true });
    this.look();
  }

  get isElsewhere(): boolean {
    return this.turn === "elsewhere";
  }

  /** From here on it is this window, wherever he was before. */
  goOnHere(): void {
    this.takeTurn({ steal: true });
  }

  private takeTurn(how: LockOptions): void {
    if (!hasLocks()) return;
    const show = (turn: "here" | "elsewhere") => {
      this.turn = turn;
      this.store.replica.poke();
    };
    navigator.locks.request(`alm.cards:${this.projectId}`, how, (lock) => {
      if (!lock) return show("elsewhere");
      show("here");
      return new Promise<void>((release) => (this.release = release));
    }).catch(() => {
      // Another window took it. That one asks about everything that has no answer yet.
      this.listening.stop();
      show("elsewhere");
    });
  }

  /** For a store that closes. */
  dispose(): void {
    for (const stop of [...this.stops, ...this.boxes.values(), this.release]) stop();
    this.listening.stop();
  }

  get stack(): Card[] {
    return stackOf(this.store, this.projectId, this.put);
  }

  // What he does

  /** The first one brings the crew to the film, so that it answers at once from then on. */
  open(): void {
    if (this.isElsewhere) this.takeTurn({ ifAvailable: true });
    this.tellCrew("open");
  }

  close(): void {
    if (this.listening.isQuiet) this.tellCrew("close");
  }

  /** He goes on, and the scene becomes whatever he asked for. Nobody has to know yet what that is. */
  leave(sceneId: string, how: NonNullable<CardNote["left"]>): void {
    changeNote(sceneId, (note) => ({ ...note, left: how, isBack: undefined, why: undefined }));
    this.settle(sceneId);
  }

  later(sceneId: string): void {
    keepLocal(LATER + this.projectId, JSON.stringify({ ...this.put, [sceneId]: Date.now() }));
    // One that came back to him was the next one. Not any more.
    if (noteOn(sceneId).isBack) changeNote(sceneId, (note) => ({ ...note, isBack: undefined }));
    this.store.replica.poke();
  }

  /** Takes back the last thing he said here, with the marks he made for it and what came of it. False when there is none. */
  takeBack(sceneId: string): Promise<boolean> {
    return this.listening.takeBack(sceneId);
  }

  /** Scenes he called Ready get the new voice as well, each as a new version that is Ready again. */
  changeThere(sceneId: string, { ids: [id = ""], kept }: Answer): void {
    if (!kept) return;
    askForRecast(this.projectId, kept, { sceneId, id });
    this.changeAnswer(sceneId, id, (answer) => ({ ...answer, isChangingThere: true }));
    this.look();
  }

  private changeAnswer(sceneId: string, phraseId: string, next: (answer: Answer) => Answer): void {
    changeNote(sceneId, (note) => ({ ...note, answers: note.answers?.map((each) => (each.ids.includes(phraseId) ? next(each) : each)) }));
  }

  /** The voices for scenes he called Ready are made, or never will be. */
  private recast(): void {
    if (this.turn !== "here") return;
    for (const outcome of recast(this.store, this.projectId, this.voicesAsked)) {
      const { sceneId, id } = outcome.recast.from;
      this.changeAnswer(sceneId, id, ({ kept: _, isChangingThere: __, ...answer }) => {
        if ("why" in outcome) return { ...answer, told: outcome.why };
        const told = (answer.told ?? "").replace(/ (?:One|\d+) you called Ready keeps? the old voice\./g, "");
        const many = outcome.recast.sceneIds.length;
        return { ...answer, changeIds: [...answer.changeIds, ...outcome.changeIds], told: `${told} ${many === 1 ? "The one you called Ready has it" : `The ${many} you called Ready have it`} too.` };
      });
    }
  }

  /** The last thing he did on any card that has no step in the script yet: something he said or drew, or a scene he had made again. */
  get lastDone(): { is: "said" | "made"; sceneId: string; at: number } | undefined {
    const said = scenesOf(this.store, this.projectId).flatMap(({ id }) => {
      const note = noteOn(id);
      const at = lastSaid(note);
      return at > 0 && !note.sent ? [{ is: "said" as const, sceneId: id, at }] : [];
    });
    const made = this.made.slice(-1).map(({ sceneId, at }) => ({ is: "made" as const, sceneId, at }));
    return [...said, ...made].sort((a, b) => a.at - b.at).at(-1);
  }

  /** Puts another way of a scene up, or says why not. What he is writing is never taken from him. */
  takeWay(sceneId: string, wayId: string): Record<string, string> | undefined {
    const scene = this.store.get("scene", sceneId);
    // The drawing on its way is of the one that is up, and would land on the other.
    if (!scene || drawingNews(this.store, scene)?.type === "drawing") return undefined;
    if (isWritingIn(this.store, scene)) {
      this.store.say("Finish the text you are in first. Then the other way can come.");
      return undefined;
    }
    const was = takeWay(this.store, scene, wayId);
    // What he had changed is in the way that was up. These are other words, with marks of their own.
    if (was) changeNote(sceneId, (note) => ({ ...note, was: undefined }));
    return was;
  }

  /** The camera is another one, chosen by hand. It is part of what he wants, and is drawn when he goes on. */
  chooseCamera(sceneId: string, camera: string, changeIds: string[]): void {
    const now = clock();
    const phrase = { id: newId(), text: `Camera: ${camera}`, from: now, to: now };
    changeNote(sceneId, (note) => withAnswer(withHeard(openOf(note), phrase), { ids: [phrase.id], kinds: ["picture"], isUnclear: false, changeIds }));
  }

  /**
   * Takes that back: his words and marks are on the card again, over the picture they are about. A drawing on
   * its way still comes, and is one of the revisions then. Says which scene it was.
   */
  unmake(): string | undefined {
    const last = this.made.pop();
    if (!last) return undefined;
    const { sceneId, note, shown } = last;
    const pin = shown && this.store.change("Keep the picture as it was", (tx) => tx.patch("shot", shown.shot.id, { pickedTakeId: shown.take.id }));
    const { answers = [] } = note;
    const newest = answers.at(-1);
    // Taking back his words takes this back as well.
    changeNote(sceneId, () => ({ ...note, ...(newest && pin && { answers: [...answers.slice(0, -1), { ...newest, changeIds: [...newest.changeIds, pin] }] }) }));
    return sceneId;
  }

  // What happens by itself

  readonly look = (): void => {
    if (this.isLooking || !this.store.hasProject(this.projectId)) return;
    this.isLooking = true;
    try {
      this.recast();
      for (const scene of scenesOf(this.store, this.projectId)) {
        this.openBox(scene.id);
        dropLost(this.store, scene.id);
        if (noteOn(scene.id).heard.length > 0 || this.listening.isAsking(scene.id)) this.listen(scene.id);
        if (!noteOn(scene.id).left) this.left.delete(scene.id);
        else {
          this.left.add(scene.id);
          this.settle(scene.id);
        }
      }
    } finally {
      this.isLooking = false;
    }
  };

  /** His words find their scene also when he is on the next one, or has left. */
  private openBox(sceneId: string): void {
    if (!this.boxes.has(sceneId)) this.boxes.set(sceneId, openBox(boxOf(sceneId), (words: Words) => hear(sceneId, words)));
  }

  private listen(sceneId: string): void {
    if (this.turn === "here") this.listening.listen(sceneId);
  }

  private promptFor(sceneId: string, shown: Shown, { said, before, marks, pictures }: Said): string {
    const { store, projectId } = this;
    const kit = kitOf(store, store.get("project", projectId)?.data);
    const scenes = scenesOf(store, projectId);
    const at = scenes.findIndex(({ id }) => id === sceneId);
    const scene = scenes[at];
    if (!scene) return said;
    return askAbout({ scene, beats: shown.beats, ...(kit.brand && { product: { name: kit.name, text: kit.product } }), limits: describeLimits(kit), said, before, marks, pictures, voices: voicesIn(store, projectId), number: at + 1, camera: shown.camera ?? "" });
  }

  private read(sceneId: string, reply: string, shown: Shown): "moved" | "writing" | (() => Written) {
    const { store } = this;
    const scene = store.get("scene", sceneId);
    if (!scene) return "moved";
    const changes = changesIn(reply, shown.beats);
    if (!isAsShown(store, scene, shown, changes, this.ours)) return "moved";
    if (isWritingIn(store, scene)) return "writing";
    return () => {
      const done = apply(store, scene, shown, changes);
      remember(store, store.get("scene", sceneId) ?? scene, shown, changes, this.ours);
      if (done.heard.length > 0) this.toHear = { sceneId, beatIds: done.heard.filter((id) => store.get("beat", id)?.data.sceneId === sceneId) };
      return { kinds: changes.kinds, isUnclear: changes.isUnclear, changeIds: done.changeIds, ...(changes.picture && { seen: changes.picture }), ...(done.told && { told: done.told }), ...(asksForWeb(reply) && { [changes.kinds.length > 0 ? "told" : "why"]: NO_WEB }), ...(done.kept && { kept: done.kept }), was: done.was };
    };
  }

  /** He has gone on from this one. Once everything he said is answered, it is known what becomes of it. */
  private settle(sceneId: string): void {
    if (this.turn !== "here") return;
    const { store } = this;
    const note = noteOn(sceneId);
    const scene = store.get("scene", sceneId);
    const talking = talkingNow(boxOf(sceneId));
    if (!note.left || !scene || !isAllSaid(talking)) return;
    const { waiting, isPicture, isUnclear } = standingOf(note);
    if (waiting.length > 0) return;
    if (note.sent) return this.finish(scene, note);
    if (note.left !== "ready" && talking.isMissing) return this.bringBack(sceneId, "Part of what you said couldn’t be written down. Say it again, or type it.");
    const isAgain = note.left === "again" || (note.left === "lit" && isPicture);
    if (note.left === "lit" && isUnclear) return this.bringBack(sceneId);
    if (!isAgain) return this.oldVoicesIn(scene).length > 0 && this.waitForVoices(sceneId) ? undefined : this.approve(scene);
    if (isBringing(note)) return;
    // The one before is still being drawn. This one has its turn when that is there, and starts from it.
    if (drawingNews(store, scene)?.type === "drawing") return;
    // One he said yes to opens again for this, if there is anything to draw.
    const open: Scene = { ...scene, data: { ...scene.data, status: "revise" } };
    if (!canRedraw(store, open)) return this.bringBack(sceneId, hasPictureInIt(store, open) ? "This scene has footage or a picture of your own, so it isn’t drawn." : "There is nothing to draw in this scene.");
    this.make(scene, note);
  }

  private bringBack(sceneId: string, why?: string): void {
    changeNote(sceneId, (note) => ({ ...note, left: undefined, isBack: true, ...(why && { why }) }));
    // After the note, because this tells everybody who listens, and that is this too.
    settleWords(boxOf(sceneId));
  }

  /** Lines that still have an older voice on them, because the one he asked for isn't made yet. */
  private oldVoicesIn(scene: Scene): Beat[] {
    if (!noteOn(scene.id).answers?.some(({ kinds }) => kinds.includes("voice"))) return [];
    return beatsOf(this.store, scene).filter((beat) => hasOldVoice(this.store, beat));
  }

  /** Ready keeps what he heard, so it waits a moment for what he asked to hear. */
  private waitForVoices(sceneId: string): boolean {
    const since = this.waitsSince.get(sceneId) ?? performance.now();
    if (!this.waitsSince.has(sceneId)) setTimeout(this.look, VOICE_MS + 50);
    this.waitsSince.set(sceneId, since);
    return performance.now() - since < VOICE_MS;
  }

  private approve(scene: Scene): void {
    const { id } = scene;
    if (this.saving.has(id)) return;
    this.saving.add(id);
    this.waitsSince.delete(id);
    // It took too long. Without the old one on it, a line gets its new voice whenever that is made.
    const old = isLocked(scene) ? [] : this.oldVoicesIn(scene);
    if (old.length > 0) this.store.change("Drop an old voice", (tx) => old.forEach((beat) => tx.patch("beat", beat.id, { voiceAssetId: null })));
    if (!isLocked(scene)) setStatus(this.store, [id], "approved");
    changeNote(id, (note) => ({ ...note, sent: YES }));
    // Killed before the yes is on this device, it would be gone along with what he said.
    void this.store.saved().then(() => {
      this.saving.delete(id);
      if (noteOn(id).sent === YES) this.forget(id);
    });
  }

  private forget(sceneId: string): void {
    clearNote(sceneId);
    settleWords(boxOf(sceneId));
  }

  private make(scene: Scene, all: CardNote): void {
    const shown = drawingOf(this.store, scene);
    // Marks he made on another picture lie on something else by now.
    const note = all.takeId === shown?.take.id ? all : { ...all, marks: [] };
    const said = wishOf(note);
    // Nothing new, and the last drawing failed. So it is what he wanted then.
    const wish = isWish(said) ? said : failedWish(this.store, scene);
    if (isLocked(scene)) setStatus(this.store, [scene.id], "revise");
    const now = this.store.get("scene", scene.id) ?? scene;
    if (!redraw(this.store, now, wish && listOf(wish), wish)) return this.bringBack(scene.id, "It can’t be drawn right now. Try it again in a moment.");
    const { left: _, isBack: __, why: ___, ...before } = note;
    this.made.push({ sceneId: scene.id, note: before, shown, at: Date.now() });
    const work = comingWork(this.store, scene.id);
    if (work) changeNote(scene.id, (each) => ({ ...each, sent: work.id }));
    else this.forget(scene.id);
  }

  /** It is dealt with, and his words go once that is safe. What got lost with the browser is done again. */
  private finish({ id }: Scene, { sent }: CardNote): void {
    const { store } = this;
    if (this.saving.has(id)) return;
    if (sent === YES ? isLocked(store.get("scene", id)) : store.get("job", sent)) return this.forget(id);
    if (sent !== YES && (comingWork(store, id)?.id === sent || store.status !== "live")) return;
    changeNote(id, (note) => ({ ...note, sent: undefined }));
    this.settle(id);
  }

  private tellCrew(step: "open" | "close"): void {
    // Without it the first answer takes a little longer. That is all.
    void this.store.startJob({ id: newId(), type: "crew", projectId: this.projectId, input: { prompt: "", context: { ask: "card", step } } }).catch(() => undefined);
  }

  private get put(): Record<string, number> {
    try {
      return later.safeParse(JSON.parse(readLocal(LATER + this.projectId) ?? "{}")).data ?? {};
    } catch {
      return {};
    }
  }
}

/** His caret is in a text of this scene, or there are two versions of one and he hasn't chosen yet. */
function isWritingIn(store: Store, scene: Scene): boolean {
  const texts = [[scene.id, "action"], ...beatsOf(store, scene).flatMap(({ id }) => [[id, "line"], [id, "action"]]), ...shotsOf(store, scene).map(({ id }) => [id, "camera"])] as [string, string][];
  if (texts.some(([id, field]) => store.heldEdit(id, field) !== null)) return true;
  const id = isWriting() ? document.activeElement?.closest<HTMLElement>("[data-for]")?.dataset.for : undefined;
  return texts.some(([each]) => each === id);
}

const isWriting = (): boolean => document.activeElement instanceof HTMLTextAreaElement && !document.activeElement.readOnly;

const open = new WeakMap<Store, Map<string, Cards>>();

/** The one that listens for this film. It stays as long as the page does. */
export function cardsOf(store: Store, projectId: string): Cards {
  const all = open.get(store) ?? new Map<string, Cards>();
  open.set(store, all);
  const known = all.get(projectId) ?? new Cards(store, projectId);
  all.set(projectId, known);
  return known;
}

/**
 * Goes on with what he said on a card before the app last closed, in whatever room it opens. Call it once, with
 * the films on this device loaded.
 */
export function resumeCards(store: Store): void {
  const films = new Set([...scenesWithNotes().flatMap((id) => store.get("scene", id)?.projectId ?? []), ...filmsWithRecasts()]);
  for (const projectId of films) cardsOf(store, projectId);
}
