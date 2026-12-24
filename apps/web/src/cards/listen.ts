import { undoAnswer } from "../crew/ask";
import { newId } from "../protocol";
import { RequestError, type Store } from "../store";
import { changeNote, noteOn } from "./keep";
import { type Answer, lastSaid, sentencesOf, standingOf, withAnswer } from "./note";
import { takeOff } from "./pictures";
import { wordsFor } from "./stroke";

/** After this long without an answer the card comes back to him. One that comes late still counts. */
const PATIENCE_MS = 15_000;
const RETRY_MS = 3_000;
/** This long after a question what he says still belongs to it. Later it is a question of its own, or nothing would change while he goes on talking. */
const JOIN_MS = 1_500;
/** How often the crew is asked again, when he changed the lines meanwhile or it broke down. */
const TRIES = 3;

/** One thing he said, on its way to the crew and back. */
type Asking<S> = {
  /** The same when he goes on in the middle of an answer. Then the older question is dropped. */
  about: string;
  ids: string[];
  text: string;
  /** Undefined until it is sent. */
  jobId: string | undefined;
  /** What the crew was shown. */
  shown: S | undefined;
  askedAt: number;
  tries: number;
  isLate: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
};

/** One question as the crew reads it: what he said, where his marks lie, and what he said just before. */
export type Said = { said: string; before: string[]; marks: { number: number; what: string }[]; /** How many pictures he has put with it. */ pictures: number };
export type Written = Omit<Answer, "ids"> & { was?: Record<string, string> };

/** What a card is about: a scene, or somebody in one. All of these go by its id. */
export type Subject<S> = {
  shown: (id: string) => S | undefined;
  prompt: (id: string, shown: S, said: Said) => string;
  /** `moved` when he wrote in it since, `writing` while his caret is in it, or else what writes the answer. */
  read: (id: string, reply: string, shown: S) => "moved" | "writing" | (() => Written);
  /** While he is in the middle of something, an answer that is there waits for him. */
  isWriting: () => boolean;
  /** Something can go on. */
  again: () => void;
};

/** Asks the crew about everything he says on a card, and has what comes back written down. */
export class Listening<S> {
  private readonly asking = new Map<string, Asking<S>[]>();
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly store: Store,
    private readonly projectId: string,
    private readonly subject: Subject<S>,
  ) {}

  get isQuiet(): boolean {
    return this.asking.size === 0;
  }

  isAsking(id: string): boolean {
    return (this.asking.get(id)?.length ?? 0) > 0;
  }

  /** Another window took over. That one asks about everything that has no answer yet. */
  stop(): void {
    for (const all of this.asking.values()) for (const { timer } of all) clearTimeout(timer);
    this.asking.clear();
    clearTimeout(this.retry);
    this.retry = undefined;
  }

  /** Writes what came back, and asks about what is new. */
  listen(id: string): void {
    for (const one of [...(this.asking.get(id) ?? [])]) this.hearBack(id, one);
    const known = new Set((this.asking.get(id) ?? []).flatMap(({ ids }) => ids));
    const fresh = standingOf(noteOn(id)).waiting.filter((each) => !known.has(each.id));
    if (fresh.length > 0) this.ask(id, fresh.map((each) => each.id), fresh.map(({ text }) => text.trim()).join(" "));
    for (const one of this.asking.get(id) ?? []) if (one.jobId === undefined) this.send(id, one);
  }

  /** Takes back the last thing he said here, with the marks he made for it and what came of it. False when there is none. */
  async takeBack(id: string): Promise<boolean> {
    const note = noteOn(id);
    const [phrase, mark, picture] = [note.heard.at(-1), note.marks.at(-1), note.pictures?.at(-1)];
    if (picture && picture.at >= lastSaid(note)) {
      takeOff(this.store, id, picture.id);
      changeNote(id, (each) => ({ ...each, left: undefined }));
      return true;
    }
    if (!phrase && !mark) return false;
    // He drew after he last said something, and it is about nothing yet.
    const sentences = sentencesOf(note);
    if (mark && !sentences.some(({ marks }) => marks.includes(note.marks.length))) {
      changeNote(id, (each) => ({ ...each, marks: each.marks.slice(0, -1), left: undefined }));
      return true;
    }
    if (!phrase) return false;
    const answer = note.answers?.find(({ ids }) => ids.includes(phrase.id));
    const ids = answer?.ids ?? [phrase.id];
    const first = Math.min(...sentences.filter(({ of }) => ids.includes(of)).flatMap(({ marks }) => marks), Number.POSITIVE_INFINITY);
    this.drop(id, ids);
    // With it goes that he went on. Or whatever waited for this answer would still happen.
    changeNote(id, (each) => {
      const answers = each.answers?.filter((one) => one !== answer);
      const isLast = !answers?.some(({ changeIds }) => changeIds.length > 0);
      return { ...each, heard: each.heard.filter((one) => !ids.includes(one.id)), marks: each.marks.filter((_, index) => index + 1 < first), answers, isBack: undefined, left: undefined, ...(isLast && { was: undefined }) };
    });
    if (answer) await undoAnswer(this.store, answer);
    return true;
  }

  drop(id: string, ids: readonly string[]): void {
    const all = this.asking.get(id) ?? [];
    for (const one of all) if (one.ids.some((each) => ids.includes(each))) clearTimeout(one.timer);
    const left = all.filter((one) => !one.ids.some((each) => ids.includes(each)));
    if (left.length > 0) this.asking.set(id, left);
    else this.asking.delete(id);
  }

  private ask(id: string, ids: string[], text: string): void {
    const all = this.asking.get(id) ?? [];
    const last = all.at(-1);
    // He paused in the middle of a thought. Nothing came of the first half yet, so it is one question.
    if (last && !last.isLate && performance.now() - last.askedAt < JOIN_MS) {
      clearTimeout(last.timer);
      Object.assign(last, { ids: [...last.ids, ...ids], text: `${last.text} ${text}`, jobId: undefined, timer: this.patience(id, last) });
      return;
    }
    const one: Asking<S> = { about: newId(), ids, text, jobId: undefined, shown: undefined, askedAt: performance.now(), tries: 0, isLate: false, timer: undefined };
    one.timer = this.patience(id, one);
    this.asking.set(id, [...all, one]);
  }

  private patience = (id: string, one: Asking<S>) => setTimeout(() => this.giveUp(id, one), PATIENCE_MS);

  private send(id: string, one: Asking<S>): void {
    if (this.retry || this.store.status !== "live") return;
    const { store, projectId, subject } = this;
    const shown = subject.shown(id);
    if (!shown) return;
    const note = noteOn(id);
    const marks = sentencesOf(note).filter(({ of }) => one.ids.includes(of)).flatMap(({ marks: numbers }) => numbers);
    const all = this.asking.get(id) ?? [];
    const prompt = subject.prompt(id, shown, {
      pictures: note.pictures?.length ?? 0,
      said: one.text,
      before: all.slice(0, all.indexOf(one)).filter(({ isLate }) => !isLate).map(({ text }) => text),
      marks: marks.flatMap((number) => {
        const mark = note.marks[number - 1];
        return mark ? [{ number, what: wordsFor(mark) }] : [];
      }),
    });
    const jobId = newId();
    Object.assign(one, { jobId, shown });
    store.startJob({ id: jobId, type: "crew", projectId, input: { prompt, context: { ask: "card", step: "say", about: one.about } } }).catch((error: unknown) => {
      if (one.jobId !== jobId) return;
      if (error instanceof RequestError && error.status >= 400 && error.status < 500) return this.fail(id, one, error.message);
      one.jobId = undefined;
      this.tryLater();
    });
  }

  private tryLater(): void {
    this.retry ??= setTimeout(() => {
      this.retry = undefined;
      this.subject.again();
    }, RETRY_MS);
  }

  /** What came of a question, if anything did by now. */
  private hearBack(id: string, one: Asking<S>): void {
    const { store, subject } = this;
    const job = store.get("job", one.jobId)?.data;
    const { shown } = one;
    if (!shown || !job || job.status === "queued" || job.status === "running") return;
    const reply = job.status === "succeeded" ? job.result?.reply : undefined;
    if (typeof reply !== "string") {
      one.tries += 1;
      if (one.tries >= TRIES) return this.fail(id, one, job.error ?? "The crew couldn’t answer.");
      one.jobId = undefined;
      return;
    }
    // He has taken it back or gone on without it. An answer that comes after that is about nothing any more.
    const note = noteOn(id);
    if (note.sent || !note.heard.some((each) => one.ids.includes(each.id))) return this.drop(id, one.ids);
    const write = subject.read(id, reply, shown);
    if (write === "moved") {
      // He wrote in these lines meanwhile. What he wrote counts, so it is asked about that.
      one.tries += 1;
      if (one.tries >= TRIES) return this.fail(id, one, "You were writing in these lines, so yours stay. What should change now?");
      one.jobId = undefined;
      return;
    }
    // Nothing is written over a line while his caret is in it.
    if (write === "writing") return;
    this.drop(id, one.ids);
    const { was, ...answer } = write();
    changeNote(id, (each) => ({ ...withAnswer(each, { ids: one.ids, ...answer }), ...(was && { was: { ...was, ...each.was } }) }));
  }

  private giveUp(id: string, one: Asking<S>): void {
    if (this.store.get("job", one.jobId)?.data.status === "succeeded") {
      // The answer is here, and waits for him: he is still writing, or has two versions of a text to choose from.
      if (this.subject.isWriting()) one.timer = this.patience(id, one);
      else this.answerWith(id, one, "A text here has two versions. Choose one first, and say it again.");
      return;
    }
    // It stays asked for. An answer that comes after all takes the place of this.
    one.isLate = true;
    this.answerWith(id, one, "The crew doesn’t answer right now. What you said is kept.");
  }

  private fail(id: string, one: Asking<S>, why: string): void {
    this.drop(id, one.ids);
    this.answerWith(id, one, why);
  }

  private answerWith(id: string, { ids }: Asking<S>, why: string): void {
    changeNote(id, (note) => withAnswer(note, { ids, kinds: [], isUnclear: true, why, changeIds: [] }));
  }
}
