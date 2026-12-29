import { boxOf } from "../cards/cards";
import { asksForWeb, NO_WEB } from "../cards/changes";
import { changeNote, clearNote, hear, noteOn, onNotes } from "../cards/keep";
import { Listening, type Written } from "../cards/listen";
import { type CardNote, hasSaid, isBringing, isWish, lastSaid, listOf, standingOf, type Wish, wishOf } from "../cards/note";
import { dropLost } from "../cards/pictures";
import { madeWhen, type State } from "../cards/stack";
import { voicesIn } from "../cards/voices";
import { findVoice, VOICES } from "../cast/voices";
import { undoAnswer } from "../crew/ask";
import { startWork } from "../crew/jobs";
import { kitOf } from "../kit/kit-of";
import { describeLimits } from "../kit/limits";
import { isAllSaid, onTalking, openBox, settleWords, talkingNow, type Words } from "../memo";
import type { Store } from "../store";
import { keepLocal, readLocal } from "../store/local";
import { askAboutPerson, likesOf, personChanges } from "./changes";
import { frontOf } from "../cast/making";
import { besides, comingFor, failedFor, isAgain, letThrough, newPeople, type Person, rename, sayYes, scenesWith, stuckFor, troubleFor, type Version, versionsOf } from "./people";

const UP = "alm.casting.up.";
const LATER = "alm.casting.later.";

/** One person on the stack. `turn` says when the card went to the back, as on a scene's. */
export type PersonCard = { id: string; state: State; turn: number; isBack: boolean; /** He has said yes to them before. */ isCast: boolean; /** And there are new pictures of them to choose from. */ isAgain: boolean; /** Or there should be, and this is why not. */ trouble: string | undefined };
type Shown = { person: Person; up: Version | undefined };

/** Listens while he goes through the new people of a film, as `Cards` does for its scenes. */
export class Casting {
  private readonly listening: Listening<Shown>;
  private readonly boxes = new Map<string, () => void>();
  private readonly stops: readonly (() => void)[];
  private readonly made: { id: string; note: CardNote; up: string | undefined; at: number; changeIds: string[] }[] = [];
  private isLooking = false;

  constructor(
    private readonly store: Store,
    readonly projectId: string,
  ) {
    this.listening = new Listening(store, projectId, {
      shown: (id) => {
        const person = store.get("character", id);
        return person && { person, up: this.upOf(person) };
      },
      prompt: (_, { person, up }, said) => askAboutPerson(person.data, versionsOf(person), up ? versionsOf(person).indexOf(up) : -1, voicesIn(store, projectId).get(person.data.name.trim()) ?? "", scenesWith(store, projectId, person).map(({ scene }) => scene.data.title), describeLimits(kitOf(store, store.get("project", projectId)?.data)), said),
      read: (id, reply) => (isWritingAbout(id) ? "writing" : () => this.write(id, reply)),
      isWriting: () => document.activeElement instanceof HTMLTextAreaElement,
      again: this.look,
    });
    const onOut = () => queueMicrotask(this.look);
    document.addEventListener("focusout", onOut);
    this.stops = [store.subscribe(this.look), onNotes(this.look), onTalking(this.look), () => document.removeEventListener("focusout", onOut)];
    this.look();
  }

  dispose(): void {
    for (const stop of [...this.stops, ...this.boxes.values()]) stop();
    this.listening.stop();
  }

  get stack(): PersonCard[] {
    return newPeople(this.store, this.projectId).map((person) => {
      const note = noteOn(person.id);
      const { left, isBack = false } = note;
      const coming = comingFor(this.store, this.projectId, person);
      const isOpen = hasSaid(note);
      // The first three come one after another, and he can look at those that are there.
      // Without a picture there is nothing to look at yet, and what he asked for himself he waits for. The run draws the first three.
      const isHis = coming !== undefined && (coming.input.over !== undefined || coming.input.run === undefined);
      // Unless he has to know why it isn't there. Then he can still take one that is, or somebody else.
      const isNew = person.data.stage === "mockup";
      const again = isAgain(person);
      const trouble = stuckFor(this.store, this.projectId, person) && troubleFor(this.store, this.projectId, person);
      const isMaking = ((isNew && versionsOf(person).length === 0) || isHis) && troubleFor(this.store, this.projectId, person) === undefined;
      const state = left ? "moment" : !isNew && (person.data.stage === "extra" || (!isMaking && !isOpen && !again && !trouble)) ? "ready" : isMaking && !isOpen ? "making" : "waiting";
      const last = versionsOf(person).at(-1);
      const madeAt = last?.over ? Date.parse(this.store.get("asset", last.assetId)?.updatedAt ?? "") || 0 : 0;
      return { id: person.id, state, turn: Math.max(Number(readLocal(LATER + person.id) ?? 0), madeAt), isBack, isCast: !isNew, isAgain: again, trouble };
    });
  }

  /** The picture he looks at: the one he picked, the one he said yes to while there is no newer question, or else the newest that came of what he said, or the first. */
  upOf(person: Person): Version | undefined {
    const all = versionsOf(person);
    const picked = readLocal(UP + person.id);
    const last = all.at(-1);
    const front = person.data.stage === "mockup" || isAgain(person) ? undefined : frontOf(person.data);
    return all.find(({ assetId }) => assetId === picked) ?? all.find(({ assetId }) => assetId === front) ?? (last?.over ? last : besides(all, last)[0]);
  }

  pick(id: string, assetId: string | null): void {
    // His marks lie on the other one, where he doesn't see them any more.
    const { marks, takeId } = noteOn(id);
    if (marks.length > 0 && takeId !== assetId) changeNote(id, (note) => ({ ...note, marks: [], takeId: undefined }));
    keepLocal(UP + id, assetId);
    this.store.replica.poke();
  }

  // What he does

  leave(id: string, how: NonNullable<CardNote["left"]>): void {
    changeNote(id, (note) => ({ ...note, left: how, isBack: undefined, why: undefined }));
    this.settle(id);
  }

  later(id: string): void {
    keepLocal(LATER + id, String(Date.now()));
    if (noteOn(id).isBack) changeNote(id, (note) => ({ ...note, isBack: undefined }));
    this.store.replica.poke();
  }

  /** Everybody new who waits for him with a picture, as they are lit now. Whoever he said something about has that first. */
  get lit(): { person: Person; up: Version }[] {
    return this.stack.flatMap(({ id, state, isCast }) => {
      const person = state === "waiting" && !isCast && !hasSaid(noteOn(id)) ? this.store.get("character", id) : undefined;
      const up = person && this.upOf(person);
      return person && up ? [{ person, up }] : [];
    });
  }

  goWithAll(): void {
    sayYes(this.store, this.projectId, this.lit);
  }

  extra(id: string): void {
    const person = this.store.get("character", id);
    if (!person) return;
    this.forget(id);
    letThrough(this.store, this.projectId, person);
  }

  takeBack(id: string): Promise<boolean> {
    return this.listening.takeBack(id);
  }

  /** The last thing he did that has no step in the film: something he said or drew, or another picture he asked for. */
  get lastDone(): { is: "said" | "made"; id: string; at: number } | undefined {
    const said = newPeople(this.store, this.projectId).flatMap(({ id }) => {
      const at = lastSaid(noteOn(id));
      return at > 0 ? [{ is: "said" as const, id, at }] : [];
    });
    return [...said, ...this.made.slice(-1).map(({ id, at }) => ({ is: "made" as const, id, at }))].sort((a, b) => a.at - b.at).at(-1);
  }

  /** His words and pictures are on the card again, over the picture they are about. The one on its way still comes. */
  unmake(): void {
    const last = this.made.pop();
    if (!last) return;
    this.pick(last.id, last.up ?? null);
    changeNote(last.id, () => last.note);
    void undoAnswer(this.store, last);
  }

  tellCrew(step: "open" | "close"): void {
    if (step === "close" && !this.listening.isQuiet) return;
    void this.store.startJob({ id: crypto.randomUUID(), type: "crew", projectId: this.projectId, input: { prompt: "", context: { ask: "card", step } } }).catch(() => undefined);
  }

  // What happens by itself

  readonly look = (): void => {
    if (this.isLooking || !this.store.hasProject(this.projectId)) return;
    this.isLooking = true;
    try {
      for (const { id } of newPeople(this.store, this.projectId)) {
        if (!this.boxes.has(id)) this.boxes.set(id, openBox(boxOf(id), (words: Words) => hear(id, words)));
        dropLost(this.store, id);
        if (noteOn(id).heard.length > 0 || this.listening.isAsking(id)) this.listening.listen(id);
        if (noteOn(id).left) this.settle(id);
      }
    } finally {
      this.isLooking = false;
    }
  };

  private write(id: string, reply: string): Written {
    const { store, projectId } = this;
    const changes = personChanges(reply);
    const { name, who, talks, voice, picture } = changes;
    const note = noteOn(id);
    const like = likesOf(changes.likes, note);
    const person = store.get("character", id);
    const changeIds: (string | null)[] = [];
    let told: string | undefined;
    if (person) {
      if (name && name !== person.data.name) changeIds.push(rename(store, projectId, person, name));
      const words = { ...(who && { backstory: who }), ...(talks && { speechStyle: talks }) };
      if (who || talks) changeIds.push(store.change(`Change who ${name ?? person.data.name} is`, (tx) => tx.patch("character", id, words)));
      const chosen = voice && (VOICES.find((one) => one.name.toLowerCase() === voice.voice.toLowerCase()) ?? findVoice(person.data.voice));
      if (voice && chosen) {
        changeIds.push(store.change(`Give ${person.data.name} the voice ${chosen.name}`, (tx) => tx.patch("character", id, { voice: { engine: "scratch", voiceId: chosen.voiceId, speed: voice.speed } })));
        told = `${name ?? person.data.name} sounds like ${chosen.name}.`;
      }
    }
    // "More like this", or "a jacket like this", and there is nothing to be like yet.
    const isMissing = !note.pictures?.length && like.length > 0;
    const isUnclear = changes.isUnclear || isMissing;
    const why = asksForWeb(reply) ? NO_WEB : isMissing ? "Which picture? Paste it on this card, or drop it here." : undefined;
    // The rest of what he said is done.
    if (!isUnclear && why) told = why;
    return { kinds: changes.kinds, isUnclear, ...(isUnclear && why && { why }), ...(like.length > 0 && { like }), changeIds: changeIds.filter((each) => each !== null), ...(picture && { seen: picture }), ...(told && { told }) };
  }

  /** He has gone on. Once everything he said is answered, it is known what becomes of this one. */
  private settle(id: string): void {
    const { store, projectId } = this;
    const note = noteOn(id);
    const person = store.get("character", id);
    const talking = talkingNow(boxOf(id));
    if (!note.left || !person || !isAllSaid(talking)) return;
    const { waiting, isPicture, isUnclear } = standingOf(note);
    if (waiting.length > 0) return;
    if (note.left !== "ready" && talking.isMissing) return this.bringBack(id, "Part of what you said couldn’t be written down. Say it again, or type it.");
    if (note.left === "lit" && isUnclear) return this.bringBack(id);
    if (note.left === "again" || (note.left === "lit" && isPicture)) return isBringing(note) ? undefined : this.make(person, note);
    const up = this.upOf(person);
    if (!up) return this.bringBack(id, "There is no picture yet. Make them again, or let them through as an extra.");
    this.forget(id);
    sayYes(store, projectId, [{ person, up }]);
  }

  private bringBack(id: string, why?: string): void {
    changeNote(id, (note) => ({ ...note, left: undefined, isBack: true, ...(why && { why }) }));
    settleWords(boxOf(id));
  }

  private forget(id: string): void {
    clearNote(id);
    settleWords(boxOf(id));
  }

  /** The same person with what he asked for, or three others when he asked for nothing. */
  private make(person: Person, all: CardNote): void {
    const { store, projectId } = this;
    // The one before is still on its way. This has its turn after it, unless that can be days.
    if (comingFor(store, projectId, person)) {
      const why = troubleFor(store, projectId, person);
      return why ? this.bringBack(person.id, why) : undefined;
    }
    const up = this.upOf(person);
    const note = all.takeId === up?.assetId ? all : { ...all, marks: [] };
    const said = wishOf(note);
    // One he has let go of is over.
    const failed = person.data.stage === "mockup" || stuckFor(store, projectId, person) ? failedFor(store, projectId, person) : undefined;
    // Nothing new, and the last one failed. So it is what he wanted then.
    const isSame = !isWish(said) && failed;
    const changeId = isSame ? null : askAgain(store, projectId, person, said, up);
    if (isSame) {
      // It goes by today's settings, as anything he asks for now.
      const { settings: _s, run: _r, ...input } = failed.input;
      startWork(store, "mockup", projectId, input as { characterId: string });
    }
    const { left: _, isBack: __, why: ___, ...before } = note;
    this.made.push({ id: person.id, note: before, up: up?.assetId, at: Date.now(), changeIds: changeId ? [changeId] : [] });
    this.pick(person.id, null);
    this.forget(person.id);
  }
}

/**
 * New versions of somebody: of the one he looks at, or three others when he asks for nothing, or from the photos
 * he put with it. Returns the change that keeps his photos with them, if there is one.
 */
export function askAgain(store: Store, projectId: string, person: Person, said: Wish, up: Version | undefined): string | null {
  const isNew = isWish(said);
  const photos = (said.pictures ?? []).filter(({ what }) => !what).map(({ assetId }) => assetId);
  const front = person.data.stage === "mockup" ? undefined : frontOf(person.data);
  // Whoever draws them later needs them too, such as for their sheet. The newest ones say best who it is, after the face he has said yes to.
  const changeId = photos.length === 0 ? null : store.change(`Show who ${person.data.name || "this"} is`, (tx) => tx.patch("character", person.id, { referenceAssetIds: [...new Set([...(front ? [front] : []), ...photos, ...person.data.referenceAssetIds])] }));
  const asked = isNew && { note: said, change: listOf(said) };
  // Not another one of that picture, but from the start. What he said about it before stays, such as their clothes.
  if (photos.length > 0) startWork(store, "mockup", projectId, { characterId: person.id, count: 3, ...(up && { versions: [{ description: up.description, wardrobe: up.wardrobe }] }), note: said, change: listOf(said) });
  else if (!isNew || !up) startWork(store, "mockup", projectId, { characterId: person.id, count: 3, ...asked });
  else startWork(store, "mockup", projectId, { characterId: person.id, count: 1, over: up.assetId, note: said, change: listOf(said) });
  return changeId;
}

const isWritingAbout = (id: string): boolean => document.activeElement instanceof HTMLTextAreaElement && document.activeElement.closest<HTMLElement>("[data-for]")?.dataset.for === id;

/** Since when a picture of somebody is on its way. */
export const sinceWhen = (store: Store, projectId: string, person: Person): number | undefined => {
  const work = comingFor(store, projectId, person);
  return work && madeWhen(work.id);
};

const open = new WeakMap<Store, Map<string, Casting>>();
export function castingFor(store: Store, projectId: string): Casting {
  const all = open.get(store) ?? new Map<string, Casting>();
  open.set(store, all);
  const known = all.get(projectId) ?? new Casting(store, projectId);
  all.set(projectId, known);
  return known;
}
