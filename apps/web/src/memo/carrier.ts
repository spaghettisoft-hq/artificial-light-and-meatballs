import { newId } from "../protocol";
import type { Store } from "../store";
import { type Cut, DRAFT, HELD, type Phrase, Phrases, THOUGHT } from "./phrases";
import type { Asked, Memo, Part, Piece, Shelf } from "./shelf";
import { SAMPLE_BYTES } from "./sound";

/** The most to send at once, which is about a quarter of a minute. */
const PARTS_AT_ONCE = 128;
/** An answer can get lost with its line. Asking again gives the job as it is now. */
const ASK_AGAIN_MS = 4000;
/** A phrase whose job failed this often is left out, so that the ones after it can come. */
const TRIES = 3;

export type Way = {
  store: Store;
  shelf: Shelf;
  retryMs: number;
  /** False while words he said to this field before are still on their way. */
  isNext: () => boolean;
  /** One phrase in words, in the order he said them. False when nobody saved them. */
  onHeard: (memo: Memo, index: number, phrase: Asked, text: string) => boolean;
  /** Something about it is different, such as how many words are still on their way. */
  onChange: () => void;
  /** False when some of the words aren't saved anywhere else. */
  onDone: (isSaved: boolean) => void;
  /** A phrase couldn't be written down, however often it was tried. */
  onMissing: () => void;
};

/**
 * Carries one memo from the microphone to words: to this device's disk first, then to the studio, and each
 * phrase into a job as soon as all of it is there. It goes on through a lost line and from where a closed
 * app stopped.
 *
 * A phrase is a whole thought, because the listening model only gets words right that it hears together. So
 * that he sees something meanwhile, each piece of it up to a short pause is written down too. That is a draft:
 * it is shown, and no field gets it, unless all of the phrase can't be written down.
 */
export class Carrier {
  readonly memo: Memo;
  private readonly way: Way;
  private phrases: Phrases;
  private drafts: Phrases;
  /** Pieces of the phrase he is saying now. */
  private pieces: Piece[] = [];
  private cutAt: Cut = HELD;
  /** How much of it there is, and how much of that may be sent. In bytes. */
  private length = 0;
  private kept = 0;
  /** What the studio has. Unknown until it says so. */
  private sent: number | undefined;
  /** How many phrases have been handed on. */
  private given = 0;
  private isCollecting = false;
  private isAskedAgain = false;
  private isSaved = true;
  private readonly askedAt = new Map<string, number>();
  private saved: Promise<void> = Promise.resolve();
  private isCarrying = false;
  private isClosed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** When he began to wait for the next words. */
  waitingSince: number | undefined;

  constructor(memo: Memo, way: Way) {
    this.memo = memo;
    this.way = way;
    this.phrases = new Phrases(this.end, this.cutAt);
    this.drafts = new Phrases(this.end, DRAFT);
    if (memo.phrases.length === 0 && !memo.isOver) this.save();
  }

  /** Phrases whose words aren't here yet, and the one he is in the middle of. */
  get waiting(): number {
    return this.owed + (this.pieces.length > 0 ? 1 : 0);
  }

  private get owed(): number {
    return this.memo.phrases.length - this.given;
  }

  /** What he said that isn't in his field yet, as well as it is known. */
  get draft(): string {
    return wordsIn([...this.memo.phrases.slice(this.given).flatMap(({ pieces = [] }) => pieces), ...this.pieces]);
  }

  /** It goes on without the key, so a shorter silence is the end of a thought. */
  stay(): void {
    this.phrases.cutAt = this.cutAt = THOUGHT;
  }

  /** How much he has said, in bytes. */
  get size(): number {
    return this.length;
  }

  /** Whether there are words in what he says now. */
  get isTalking(): boolean {
    return this.memo.phrases.length > 0 || this.phrases.isTalking;
  }

  /** Whether he is in the middle of a phrase. */
  get isInPhrase(): boolean {
    return this.phrases.isTalking;
  }

  /** Where the last phrase ends, in samples. */
  private get end(): number {
    return this.memo.phrases.at(-1)?.to ?? 0;
  }

  async hear(samples: Int16Array): Promise<void> {
    const part: Part = { memoId: this.memo.id, at: this.length, sound: Int16Array.from(samples).buffer };
    this.length += part.sound.byteLength;
    this.listen(samples);
    // Not sent before it is here for good, or a crash could leave the studio with more than this device.
    await this.way.shelf.add(part);
    this.kept = part.at + part.sound.byteLength;
    void this.carry();
  }

  /** Nothing more is coming. */
  finish(): void {
    const last = this.phrases.finish();
    // It is only for when he said it. All of the phrase is written down at once now.
    const piece = this.drafts.finish();
    if (piece) this.pieces.push({ ...piece, jobId: newId() });
    this.memo.isOver = true;
    if (last) this.ask([last]);
    else this.save();
    this.pieces = [];
    this.collect();
  }

  private listen(samples: Int16Array): void {
    const pieces = this.drafts.hear(samples).map((piece) => ({ ...piece, jobId: newId() }));
    this.pieces.push(...pieces);
    const phrases = this.phrases.hear(samples);
    if (phrases.length > 0) this.ask(phrases);
    else if (pieces.length > 0) {
      this.way.onChange();
      void this.carry();
    }
  }

  /** Goes on with a memo from before: whatever was recorded after its last phrase, and all that has no words. */
  async resume(): Promise<void> {
    const { shelf } = this.way;
    this.sent = undefined;
    await this.dropHalfPhrase();
    this.length = this.end * SAMPLE_BYTES;
    while (!this.memo.isOver) {
      const sound = joined(await shelf.from(this.memo.id, this.length, PARTS_AT_ONCE), this.length);
      this.length += sound.byteLength;
      this.kept = this.length;
      if (sound.byteLength === 0) this.finish();
      else this.listen(new Int16Array(sound));
    }
    this.kept = this.length;
    if (this.owed > 0) this.waitingSince = Date.now();
    this.collect();
    void this.carry();
  }

  /** A phrase is written down a moment before its last sound. After a crash in between it is found again, from what is there. */
  private async dropHalfPhrase(): Promise<void> {
    const last = this.memo.phrases.at(-1);
    if (!last || last.text !== undefined) return;
    let at = last.from * SAMPLE_BYTES;
    for (let more = 1; more > 0; at += more) more = joined(await this.way.shelf.from(this.memo.id, at, PARTS_AT_ONCE), at).byteLength;
    if (at >= last.to * SAMPLE_BYTES) return;
    this.memo.phrases.pop();
    this.memo.isOver = false;
    this.phrases = new Phrases(this.end, this.cutAt);
    this.drafts = new Phrases(this.end, DRAFT);
  }

  close(): void {
    this.isClosed = true;
    clearTimeout(this.timer);
  }

  /**
   * Takes in the words that have come. A field can save them in the store, and that tells everybody about it
   * at once, this one too. Then it goes through them again afterwards, or it would count a phrase twice and
   * pass over the one behind it.
   */
  collect(): void {
    this.isAskedAgain = this.isCollecting;
    if (this.isCollecting) return;
    this.isCollecting = true;
    try {
      this.takeIn();
    } finally {
      this.isCollecting = false;
    }
    if (this.isAskedAgain) this.collect();
  }

  private takeIn(): void {
    if (this.isClosed) return;
    const { phrases, isOver } = this.memo;
    const isDrafted = [...phrases.flatMap(({ pieces = [] }) => pieces), ...this.pieces].map((piece) => this.fill(piece)).includes(true);
    const isNew = phrases.map((phrase) => this.settle(phrase)).includes(true);
    if (isNew) this.save();
    for (let next = phrases[this.given]; next?.text !== undefined && this.way.isNext(); next = phrases[this.given]) {
      if (next.text && !this.way.onHeard(this.memo, this.given, next, next.text)) this.isSaved = false;
      this.given += 1;
      this.waitingSince = Date.now();
    }
    if (this.owed === 0) this.waitingSince = undefined;
    if (isNew || isDrafted) this.way.onChange();
    if (isOver && this.owed === 0) this.way.onDone(this.isSaved);
    else if (isNew) void this.carry();
  }

  /** Whether this piece has its words now. When its job fails there are none, and all of the phrase brings them. */
  private fill(piece: Piece): boolean {
    if (piece.text !== undefined) return false;
    const job = this.way.store.get("job", piece.jobId)?.data;
    if (job?.status !== "succeeded" || typeof job.result?.text !== "string") return false;
    piece.text = job.result.text.trim();
    return true;
  }

  /** Whether this phrase has its words now, or needs another job. */
  private settle(phrase: Asked): boolean {
    if (phrase.text !== undefined) return false;
    const job = this.way.store.get("job", phrase.jobId)?.data;
    if (job?.status === "succeeded" && typeof job.result?.text === "string") phrase.text = job.result.text.trim() || wordsIn(phrase.pieces);
    else if (job?.status === "failed" || job?.status === "cancelled") {
      phrase.failed += 1;
      if (phrase.failed < TRIES) phrase.jobId = newId();
      else {
        // Then the draft is what there is.
        phrase.text = wordsIn(phrase.pieces);
        if (!phrase.pieces?.length || phrase.pieces.some(({ text }) => text === undefined)) this.way.onMissing();
      }
    } else return false;
    return true;
  }

  private ask(found: readonly Phrase[]): void {
    if (found.length === 0) return;
    for (const { from, to } of found) {
      const isIn = (piece: Piece) => (piece.from + piece.to) / 2 < to;
      this.memo.phrases.push({ from, to, jobId: newId(), failed: 0, pieces: this.pieces.filter(isIn) });
      this.pieces = this.pieces.filter((piece) => !isIn(piece));
    }
    this.waitingSince ??= Date.now();
    this.save();
    this.way.onChange();
    void this.carry();
  }

  private save(): void {
    this.saved = this.way.shelf.save(structuredClone(this.memo));
  }

  /** Does the next thing until there is nothing to do but wait. */
  private async carry(): Promise<void> {
    if (this.isCarrying) return;
    this.isCarrying = true;
    clearTimeout(this.timer);
    let pause = ASK_AGAIN_MS;
    try {
      while (!this.isClosed && (await this.step()));
    } catch {
      // The line is gone, or the studio is. Its own count says where to go on.
      this.sent = undefined;
      pause = this.way.retryMs;
    }
    this.isCarrying = false;
    if (!this.isClosed && (this.waiting > 0 || pause !== ASK_AGAIN_MS)) this.timer = setTimeout(() => void this.carry(), pause);
  }

  /** False when everything there is has been sent and asked for. */
  private async step(): Promise<boolean> {
    const { shelf, store } = this.way;
    const { id, phrases } = this.memo;
    this.sent ??= await store.api.memoLength(id);
    const { sent, kept } = this;
    // What is over goes first, and its drafts aren't asked for any more.
    const next = [...phrases, ...this.pieces].find(({ jobId, text, to }) => text === undefined && to * SAMPLE_BYTES <= sent && Date.now() - (this.askedAt.get(jobId) ?? 0) >= ASK_AGAIN_MS);
    if (next) {
      const { jobId, from, to } = next;
      // Its id has to be on disk first, or after a crash the same words would come under another one.
      await this.saved;
      await store.startJob({ id: jobId, type: "transcribe", projectId: null, input: { memoId: id, from, to } });
      this.askedAt.set(jobId, Date.now());
      this.collect();
      return true;
    }
    if (sent >= kept) return false;
    const sound = joined(await shelf.from(id, sent, PARTS_AT_ONCE), sent);
    // The end of it never reached the disk. What did is all there is.
    if (sound.byteLength === 0) return false;
    this.sent = await store.api.sendMemo(id, sent, sound);
    return true;
  }
}

/** What a draft says. */
const wordsIn = (pieces: readonly Piece[] = []): string => pieces.flatMap(({ text }) => text || []).join(" ");

/** The sound in these parts from one byte on, up to the first gap. */
function joined(parts: readonly Part[], from: number): ArrayBuffer {
  const pieces: Uint8Array<ArrayBuffer>[] = [];
  let end = from;
  for (const { at, sound } of parts) {
    if (at > end) break;
    const piece = new Uint8Array(sound).subarray(Math.min(end - at, sound.byteLength));
    pieces.push(piece);
    end += piece.length;
  }
  const whole = new Uint8Array(end - from);
  let place = 0;
  for (const piece of pieces) {
    whole.set(piece, place);
    place += piece.length;
  }
  return whole.buffer;
}
