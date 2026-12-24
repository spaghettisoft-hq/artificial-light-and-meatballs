import { changeNote, clearNote, draw, hear, noteOn, onNotes, openOf } from "../cards/keep";
import { type CardNote, clock, hasSaid, listOf, type Mark, wishOf } from "../cards/note";
import { addPictures, dropLost, takeOff } from "../cards/pictures";
import { Hands, type Told } from "./hands";
import { tryLook } from "./map";
import { markWords } from "./words";
import { isGoing, startWork, workOf } from "../crew/jobs";
import { wordsOf } from "../genui/split";
import { canTalk, isAllSaid, leaveWordsOut, listening, onTalking, openBox, type OpenField, openField, settleWords, startTalking, stayOn, stopTalking, stopWaiting, talkingNow } from "../memo";
import { newId } from "../protocol";
import { isKeyboardHeld } from "../shell/commands";
import { spliceyAnswer, type SpliceyContext } from "../protocol/splicey";
import { here } from "../shell/router";
import type { Store } from "../store";
import { keepLocal, readLocal } from "../store/local";

/** The microphone's name for him, and that of what he was told and nobody has sent yet. */
export const SPLICEY = "splicey";
const TYPED = "alm.splicey.typed";

/** This page, for as long as it is open. Only it is asked to do something for what was said on it. */
export const PAGE = newId();

/** Something the director asked, on its way or answered. */
export type Turn = {
  jobId: string;
  said: string;
  /** What he drew with it. It stays on the page until there is an answer. */
  marks: readonly Mark[];
  /** What the page changed for it, which goes with an Undo. */
  changeIds: readonly string[];
  /** All that came of it is undone. */
  isTakenBack?: boolean;
};

/** Long enough for a change to get to the studio. */
const LAND_MS = 5_000;

export type Standing = {
  /** `near` is before anybody knows whether the key was meant for him. He shows himself, and nothing listens. */
  phase: "away" | "near" | "here";
  /** The pointer draws. */
  isPen: boolean;
  /** He stays when the key goes up. */
  staysUp: boolean;
  /** What the director said last goes as soon as all of it is here. */
  isSending: boolean;
  turn?: Turn | undefined;
  /** What he is about to press, by its name on the map. */
  pointsAt?: string | undefined;
  /** A word of his own, for what no brain is needed for. */
  word?: string | undefined;
  /** Why a picture isn't with him after all. It stays until the director goes on, and typing is not going on. */
  lost?: string | undefined;
  /** What is in the field, and how often it was sent from there. */
  typed: string;
  sent: number;
};

const AWAY: Omit<Standing, "typed" | "sent"> = { phase: "away", isPen: false, staysUp: false, isSending: false, turn: undefined, word: undefined, lost: undefined, pointsAt: undefined };

/** A mark lies on what is there with this view and this card. Playing goes on, and leaves it where it is. */
function pageNow(): string {
  const place = here();
  const { view, card, open, cut } = place.kind === "project" ? place.at : {};
  return [location.pathname, view, card, open, cut].join(" ");
}

/**
 * Splicey when he is called: the key, the microphone, the pen and what becomes of it. He belongs to no page, so
 * all of this is outside of what is on screen.
 */
export class Caller {
  now: Standing = { ...AWAY, typed: readLocal(TYPED) ?? "", sent: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly stops: (() => void)[];
  /** The field to type in, while he is up. */
  private field: HTMLTextAreaElement | null = null;
  /** The page each mark was made on. On another one it would lie on something else. */
  private readonly pages = new Map<string, string>();
  /** The director sent him home before the last words were here. They are not for the next time. After a crash they are. */
  private isCalledOff = false;
  /** What he was asked and has not come back with. */
  private out: readonly Turn[] = [];
  /** What each turn on this page was said on, for whatever he asks the page to do. */
  private readonly told = new Map<string, Told>();
  /** When this page had each of his answers. */
  private readonly heardAt = new Map<string, number>();

  constructor(private readonly store: Store) {
    const field: OpenField = {
      box: SPLICEY, isMain: false, isLast: true, group: undefined,
      element: () => this.field,
      start: () => this.come(),
      ready: () => undefined,
      key: { near: this.near, held: this.held, again: () => this.send(), leave: () => this.leave() },
    };
    const hands = new Hands(store, {
      page: PAGE,
      told: (jobId) => this.told.get(jobId),
      point: (pointsAt) => this.set({ pointsAt }),
      did: (jobId, changeIds) => this.did(jobId, changeIds),
    });
    this.stops = [
      () => hands.close(),
      store.subscribe(() => this.noteAnswers()),
      openField(field),
      openBox(SPLICEY, (words) => this.isCalledOff || hear(SPLICEY, words)),
      onTalking(() => this.now.isSending && this.flush()),
      onNotes(() => (this.now.isSending ? this.flush() : this.now.phase === "here" && this.tellTrouble())),
      store.subscribe(() => this.out.length > 0 && this.comeBack()),
    ];
  }

  close(): void {
    for (const stop of this.stops) stop();
    if (listening()?.box === SPLICEY) stopTalking(SPLICEY);
    this.set(AWAY);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(next: Partial<Standing>): void {
    this.now = { ...this.now, ...next };
    for (const listener of [...this.listeners]) listener();
  }

  /** Somebody watches a film, or it is shown to guests. */
  private get isUnwanted(): boolean {
    return isKeyboardHeld();
  }

  private near = (isNear: boolean): void => {
    if (this.now.phase === "here" || (isNear && this.isUnwanted)) return;
    this.set({ phase: isNear ? "near" : "away" });
  };

  /** From here on he hears again, and nothing of what he was sent home with. */
  private beginAnew(): void {
    stopWaiting();
    if (!this.isCalledOff) return;
    leaveWordsOut(SPLICEY);
    settleWords(SPLICEY);
    this.isCalledOff = false;
  }

  /** Up, and with the microphone on unless he brings a picture. The key says right after this whether the director holds it. */
  private come(isListening = true): void {
    if (this.isUnwanted) return;
    this.beginAnew();
    dropLost(this.store, SPLICEY);
    this.set({ phase: "here", staysUp: true, isSending: false, word: this.trouble(), turn: undefined });
    if (isListening && canTalk()) startTalking(SPLICEY);
    this.wake();
  }

  /** So that he is awake by the time the director has said it. When that doesn't get there, he only takes a little longer. */
  private wake(): void {
    if (this.store.status !== "live") return;
    const context: SpliceyContext = { ask: "splicey", step: "open", page: PAGE };
    void this.store.startJob({ id: newId(), type: "crew", projectId: null, input: { prompt: "", context } }).catch(() => undefined);
  }

  private held = (isHeld: boolean, isCut: boolean): void => {
    if (this.now.phase !== "here") return;
    const staysOn = listening()?.box === SPLICEY && listening()?.staysOn === true;
    if (isHeld) return this.set({ isPen: true, ...(!staysOn && { staysUp: false }) });
    this.set({ isPen: false });
    // He went on without letting go for that, so nothing is sent. What he said is here for when he comes back to it.
    if (isCut) this.set({ staysUp: true });
    else if (!this.now.staysUp) this.send();
  };

  private noteAnswers(): void {
    for (const { id, status } of workOf(this.store, "crew", null)) {
      if (status !== "succeeded" || this.heardAt.has(id)) continue;
      // One from before this page he has seen on another.
      const at = Date.parse(this.store.get("job", id)?.updatedAt ?? "");
      this.heardAt.set(id, at < performance.timeOrigin ? 0 : clock());
    }
  }

  /** What Splicey had told him in words before he began to say this. What is on a card is written by a model, and no price that he was told. */
  private repliesBefore(at: number): string[] {
    this.noteAnswers();
    return workOf(this.store, "crew", null).flatMap(({ id, result }) => ((this.heardAt.get(id) ?? Number.POSITIVE_INFINITY) < at ? wordsOf(spliceyAnswer.safeParse(result).data?.reply ?? "") : []));
  }

  private did(jobId: string, changeIds: readonly string[]): void {
    if (changeIds.length === 0) return;
    const more = (turn: Turn): Turn => (turn.jobId === jobId ? { ...turn, changeIds: [...turn.changeIds, ...changeIds] } : turn);
    this.out = this.out.map(more);
    if (this.now.turn) this.set({ turn: more(this.now.turn) });
  }

  /** The director went on while he worked, so he looks in again with what came of it. When he is asked something else by now, one line says it. */
  private comeBack(): void {
    for (const turn of this.out) {
      const work = workOf(this.store, "crew", null).find(({ id }) => id === turn.jobId);
      if (!work || isGoing(work)) continue;
      this.out = this.out.filter((each) => each !== turn);
      const answer = spliceyAnswer.safeParse(work.result).data;
      // The director said something else before he was done, and that is what gets the answer.
      if (this.now.turn?.jobId === turn.jobId || answer?.isCutShort || work.status === "cancelled") continue;
      if (this.now.phase === "away" && !this.isUnwanted) this.set({ phase: "here", staysUp: true, turn });
      else this.store.say((answer && (wordsOf(answer.reply) || (answer.reply && "Splicey has a card for you. Ask him again to see it."))) ?? work.error ?? "Splicey couldn’t do that.");
    }
  }

  /** By a press on him, where there is no key or another field has it. */
  call(): void {
    this.come();
    if (canTalk()) stayOn();
  }

  /** Something was pasted or dropped where nothing else wants it. */
  give = (files: readonly File[]): void => {
    if (this.isUnwanted) return;
    if (this.now.phase !== "here" || this.now.turn) this.come(false);
    addPictures(this.store, SPLICEY, files);
    if (noteOn(SPLICEY).heard.length === 0 && listening()?.box !== SPLICEY) this.set({ word: "What should I do with it?" });
  };

  /** A file is on its way over the page, and he comes to meet it. */
  peek = (isNear: boolean): void => {
    if ((this.now.phase === "near") !== isNear) this.near(isNear);
  };

  takeOff = (id: string): void => {
    takeOff(this.store, SPLICEY, id);
    if (!hasSaid(noteOn(SPLICEY))) this.set({ word: undefined });
  };

  /** A picture couldn't be used. He says so when it happens, and not only once the director has gone on without it. */
  private tellTrouble(): void {
    const trouble = this.trouble();
    if (trouble) this.set({ lost: trouble });
  }

  /** Why a picture isn't here, said once. */
  private trouble(): string | undefined {
    const { why } = noteOn(SPLICEY);
    if (why) changeNote(SPLICEY, (note) => ({ ...note, why: undefined, isBack: undefined }));
    return why;
  }

  /** A pen without the key, for a finger and for whoever has his hands full. */
  pen(isPen = !this.now.isPen): void {
    this.set({ isPen, staysUp: true });
  }

  /** Listens on, or stops and leaves what was said where it is. */
  listen(isOn: boolean): void {
    if (isOn) {
      this.beginAnew();
      startTalking(SPLICEY);
      stayOn();
    } else stopTalking(SPLICEY);
    this.set({ staysUp: true, isSending: false, word: undefined });
  }

  bindField = (element: HTMLTextAreaElement | null): void => {
    this.field = element;
  };

  focus(): void {
    this.field?.focus({ preventScroll: true });
  }

  type(text: string): void {
    keepLocal(TYPED, text || null);
    this.set({ typed: text, word: undefined });
  }

  /** One of his marks, again and again while he draws it. */
  mark(mark: Mark): void {
    this.pages.set(mark.id, pageNow());
    draw(SPLICEY, mark);
  }

  /** What is not sent yet. A mark from another page would point to the wrong thing here. */
  note = (all: CardNote): CardNote => {
    const note = openOf(all);
    return { ...note, marks: note.marks.filter(this.isHere) };
  };

  isHere = ({ id }: Mark): boolean => this.pages.get(id) === pageNow();

  /** What he offered, and the director pressed. It is as good as saying it. */
  choose(label: string): void {
    hear(SPLICEY, { id: newId(), text: label, from: clock(), to: clock() });
    this.send();
  }

  /** Sends what he said, typed and drew, once the last words are here. */
  send(): void {
    const text = this.now.typed.trim();
    if (text && hear(SPLICEY, { id: newId(), text, from: clock(), to: clock() })) {
      this.type("");
      this.set({ sent: this.now.sent + 1 });
    }
    const { lost } = this.now;
    // He may not have seen it while he was typing. The next Return sends it without the picture.
    this.set({ isSending: !lost, isPen: false, lost: undefined, ...(lost && { staysUp: true, word: lost }) });
    stopTalking(SPLICEY);
    this.flush();
  }

  private flush(): void {
    const talking = talkingNow(SPLICEY);
    if (!this.now.isSending || !isAllSaid(talking)) return;
    const note = this.note(noteOn(SPLICEY));
    const { heard, pictures = [] } = note;
    // It goes with them, or not at all.
    if (!note.why && heard.length > 0 && pictures.some(({ assetId }) => !assetId)) return;
    this.set({ isSending: false });
    if (note.why) return this.set({ staysUp: true, word: this.trouble() });
    if (!hasSaid(note)) {
      // There was no microphone, or part of it never came. He says why, and the director can type.
      if (talking.why || talking.isMissing) return this.set({ staysUp: true });
      return this.leave();
    }
    if (heard.length === 0) return this.set({ staysUp: true, word: pictures.length > 0 ? "What should I do with it?" : "I see it. What about it?" });
    const wish = wishOf(note);
    const said = wish.sentences.map((each) => each.text).join(" ");
    const seen = tryLook(this.store, wish.marks);
    const prompt = wish.marks.length === 0 ? said : seen ? listOf(wish) : `${listOf(wish)}\n\n${markWords(wish.marks)}`;
    const context: SpliceyContext = { ask: "splicey", step: "say", page: PAGE, ...(seen && { map: seen.map, marks: seen.marks }), pictures: pictures.flatMap(({ assetId }) => assetId ?? []) };
    // In one go with what goes out, so after a crash it is in one place and never in both.
    const jobId = startWork(this.store, "crew", null, { prompt, context });
    clearNote(SPLICEY);
    settleWords(SPLICEY);
    this.told.set(jobId, { words: said, known: { map: seen?.map, replies: this.repliesBefore(heard[0]?.from ?? clock()) } });
    const turn = { jobId, said, marks: wish.marks, changeIds: [] };
    this.out = [...this.out, turn];
    this.set({ staysUp: true, word: undefined, turn });
  }

  /** He leaves it at that. What was done until then stays. */
  async stop(): Promise<void> {
    const { turn } = this.now;
    if (turn) await this.store.stopJob(turn.jobId).catch(() => this.store.say("That didn’t reach the studio. He goes on for now."));
  }

  /** Takes back all that came of the last thing the director said, or nothing. */
  async undo(): Promise<void> {
    const { turn } = this.now;
    if (!turn || turn.isTakenBack) return;
    // The studio has to know a change before it can take it back.
    for (const until = performance.now() + LAND_MS; turn.changeIds.length > 0 && this.store.waitingCount > 0 && performance.now() < until; ) await new Promise((done) => setTimeout(done, 40));
    const why = await this.store.undoJob(turn.jobId, turn.changeIds);
    if (why) this.store.say(why);
    else if (this.now.turn?.jobId === turn.jobId) this.set({ turn: { ...turn, isTakenBack: true } });
  }

  /** Home. What he typed waits for the next time, and what was asked goes on. */
  leave(): void {
    if (listening()?.box === SPLICEY) stopTalking(SPLICEY);
    this.isCalledOff = true;
    for (const { id, assetId } of noteOn(SPLICEY).pictures ?? []) if (!assetId) takeOff(this.store, SPLICEY, id);
    clearNote(SPLICEY);
    this.pages.clear();
    this.set(AWAY);
  }
}
