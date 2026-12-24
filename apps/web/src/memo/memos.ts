import { newId } from "../protocol";
import { hasLocks } from "../store/journal";
import type { Store } from "../store";
import { same } from "../store/same";
import { Carrier } from "./carrier";
import { type Microphone, MicrophoneError, type NoMicrophone } from "./microphone";
import { openEar } from "./ear";
import { type Memo, SafeShelf, type Shelf } from "./shelf";
import { loudness, RATE, SAMPLE_BYTES } from "./sound";
import { clock, type Times, timesOf } from "./spoken";

/** One phrase in words, and when he said it, on `clock`. Told the same `index` of a memo twice, a box has it already. */
export type Heard = { memoId: string; index: number; text: string; /** The field he said it to. */ box: string; from: number; to: number; times?: Times };

/** What a field can say about what he is saying to it. */
export type Talking = {
  /** Whether it is known what is still on its way. It takes a moment at the start, and right after he stops. */
  isReady: boolean;
  /** `opening` is while the device gets its microphone ready, or asks him whether it may. */
  phase: "off" | "opening" | "listening";
  /** It goes on until he ends it, and holds nothing for that. */
  staysOn: boolean;
  /** ALM itself is heard now, so nothing is written down. */
  isOver: boolean;
  /** From 0 to 1, for showing that it hears him. */
  level: number;
  /** Whether there was a voice since he began. */
  hasSpoken: boolean;
  /** Phrases he has said whose words aren't here yet, with the one he is in the middle of. */
  waiting: number;
  /** What he said that isn't in the field yet, as it was heard so far. All of it is heard once more before it goes there. */
  draft: string;
  /** The words take longer than they should. What he said is safe on this device. */
  isStuck: boolean;
  /** Something he said since he began couldn't be written down. */
  isMissing: boolean;
  /** Why it stopped by itself, or never began. */
  why?: NoMicrophone | "lost" | "long" | "quiet" | undefined;
};

/** Nobody is talking. */
export const SILENT: Talking = { isReady: true, phase: "off", staysOn: false, isOver: false, level: 0, hasSpoken: false, waiting: 0, draft: "", isStuck: false, isMissing: false };

type Options = {
  store: Store;
  shelf: Shelf;
  /** Puts words where they belong, in the order he said them. False when they aren't saved there. */
  onHeard: (heard: Heard) => boolean;
  /** A recording is gone from this device for good. */
  onRemoved?: (memoId: string) => void;
  retryMs?: number;
  keptMs?: number;
  microphone?: typeof openEar;
};

const RETRY_MS = 1500;
/**
 * How long a recording stays after its words are in their field. A field may keep them in localStorage, which
 * a browser writes to the disk when it likes. If it is killed before that, they come again from here.
 */
const KEPT_MS = 5 * 60_000;
/** After this long without words he should know why. */
const STUCK_MS = 6000;
/** Nobody has said anything for this long, so he has forgotten it. In samples. */
const QUIET = 3 * 60 * RATE;
/** Sound comes many times a second. After a gap like this the Mac was asleep, and whoever is there now didn't turn it on. */
const GAP_MS = 10_000;
/** Ordinary speech is far from the loudest a microphone can hear. */
const LOUD = 6;
/** How much of the last loudness is left a moment later, about 23 times a second. */
const FADE = 0.88;
/** A little less than the studio takes. Somebody who forgot to stop is not heard all day. */
const LONGEST = 55 * 60 * RATE * SAMPLE_BYTES;

/**
 * Everything he says into the microphone, now and before the app last closed. If that was in the middle
 * of a sentence, the next start goes on from there, and the words still come.
 */
export class Memos {
  private readonly options: Options;
  private readonly carriers = new Map<string, Carrier>();
  private readonly releases = new Map<string, () => void>();
  /** Memos whose words are all in their field, and the field. */
  private readonly done = new Map<string, { box: string; timer: ReturnType<typeof setTimeout> }>();
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private current: Carrier | undefined;
  /** The field he talks to now, or talked to last, and how that goes. */
  box = "";
  private now: Pick<Talking, "phase" | "staysOn" | "isOver" | "level" | "hasSpoken" | "why"> = SILENT;
  /** Fields that some of his words never reached. */
  private readonly missing = new Set<string>();
  /** What each field was told last. */
  private readonly told = new Map<string, Talking>();
  /** The press that asked for a microphone. A device can take a while, and he may have let go by then. */
  private asking: object | undefined;
  /** The press whose microphone is heard now. */
  private session: object | undefined;
  private microphone: Microphone | undefined;
  /** How long nobody has said anything, in samples, and when the last sound came. */
  private quiet = 0;
  private heardAt = 0;
  /** He stopped, and the last of what he said is on its way from the microphone. */
  private closing: object | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: Options) {
    this.options = options;
    this.unsubscribe = options.store.subscribe(() => {
      for (const each of [...this.carriers.values()]) each.collect();
    });
  }

  static async open(database: string, options: Omit<Options, "shelf">): Promise<Memos> {
    const memos = new Memos({ ...options, shelf: await SafeShelf.open(database) });
    await memos.recover();
    return memos;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** The same object comes back until something about this field is different. */
  talking = (box: string): Talking => {
    const all = [...this.carriers.values()].filter(({ memo }) => memo.box === box);
    const waiting = all.reduce((sum, each) => sum + each.waiting, 0);
    const next: Talking = {
      ...SILENT,
      ...(box === this.box && this.now),
      isReady: !(this.closing && box === this.box),
      waiting,
      draft: all.flatMap((each) => each.draft || []).join(" "),
      isStuck: waiting > 0 && stuckAt(all) <= Date.now(),
      isMissing: this.missing.has(box),
    };
    const before = this.told.get(box);
    if (before && same(before, next)) return before;
    this.told.set(box, next);
    return next;
  };

  /** The field he talks to now, or undefined. */
  get listening(): { box: string; staysOn: boolean; isOver?: boolean } | undefined {
    return this.now.phase === "off" ? undefined : { box: this.box, staysOn: this.now.staysOn, isOver: this.now.isOver };
  }

  /** It listens until he ends it, or has forgotten it. */
  stay(): void {
    if (!this.listening) return;
    this.current?.stay();
    this.show({ staysOn: true });
  }

  /** From this moment on he talks to another field. What he said before is for the one he said it to, and the microphone never closes. */
  move(box: string): void {
    if (!this.listening || box === this.box) return;
    this.missing.delete(box);
    const { current } = this;
    const { hasSpoken } = this.now;
    // Still opening, it is for that field once it is open.
    if (!current) {
      this.box = box;
      return this.show({});
    }
    this.current = undefined;
    current.finish();
    this.begin(box);
    this.show({ hasSpoken });
  }

  /** Opens the microphone. Call it from a press or a key. */
  async listen(box: string): Promise<void> {
    // He goes on right away. What the microphone still had is part of what he says now.
    if (this.closing) this.finishClosing();
    if (this.current || this.asking) {
      if (box === this.box) return;
      // One microphone, and he turned to another field with it.
      this.stop();
      this.finishClosing();
    }
    const asked = {};
    this.asking = asked;
    this.box = box;
    this.missing.delete(box);
    this.show({ phase: "opening", staysOn: false, level: 0, hasSpoken: false, why: undefined });
    try {
      const open = this.options.microphone ?? openEar;
      const isNow = () => this.session === asked;
      const microphone = await open({
        onSound: (samples) => isNow() && this.hear(samples),
        onOver: (isOver) => isNow() && !this.closing && this.show({ isOver }),
        onLost: () => isNow() && this.stop("lost"),
      });
      if (this.asking !== asked) return void microphone.stop();
      this.microphone = microphone;
      this.session = asked;
      this.begin(this.box);
    } catch (error) {
      if (this.asking === asked) this.show({ phase: "off", staysOn: false, why: error instanceof MicrophoneError ? error.why : "unsupported" });
    } finally {
      if (this.asking === asked) this.asking = undefined;
    }
  }

  /** He let go. Nothing listens from here on, and words for the end are still on their way. */
  stop(why?: Talking["why"]): void {
    this.asking = undefined;
    if (this.closing) return;
    const { microphone } = this;
    this.microphone = undefined;
    if (!microphone) return this.end(why);
    const closing = {};
    this.closing = closing;
    this.show({ phase: "off", staysOn: false, isOver: false, level: 0, why });
    void Promise.resolve(microphone.stop()).then(() => this.closing === closing && this.finishClosing(why));
  }

  private finishClosing(why?: Talking["why"]): void {
    if (!this.closing) return;
    this.closing = undefined;
    this.session = undefined;
    this.end(why);
  }

  /** He would rather go on without the words that don't come. They may have said whose idea it is, so they count as missing. */
  leaveOut(box: string): void {
    for (const each of [...this.carriers.values()]) if (each !== this.current && each.memo.box === box) {
      this.forget(each);
      this.remove(each.memo.id);
    }
    this.missing.add(box);
    this.show({});
  }

  /** What he said here is sent. Its recordings can go, and what was wrong with it is no news any more. */
  settle(box: string): void {
    // Only when what he sent is really on this device. A crash before that has them again.
    const sent = [...this.done].flatMap(([id, each]) => (each.box === box ? [id] : []));
    if (sent.length > 0) void this.options.store.saved().then(() => sent.forEach((id) => this.remove(id)));
    this.missing.delete(box);
    this.show(box === this.box ? { why: undefined } : {});
  }

  /** A memo starts here. */
  begin(box: string): void {
    if (this.current) return;
    this.box = box;
    this.quiet = 0;
    this.heardAt = clock();
    const memo: Memo = { id: newId(), box, startedAt: clock(), phrases: [], isOver: false };
    void lockOn(memo.id).then((release) => release && (this.carriers.has(memo.id) ? this.releases.set(memo.id, release) : release()));
    this.current = this.carrierFor(memo);
    if (this.now.staysOn) this.current.stay();
    this.show({ phase: "listening", level: 0, hasSpoken: false, why: undefined });
  }

  /** What the microphone hears, as it comes. */
  hear(samples: Int16Array): void {
    if (!this.current || samples.length === 0) return;
    const { current } = this;
    const now = clock();
    if (current.size === 0) current.memo.startedAt = now - (samples.length / RATE) * 1000;
    void current.hear(samples);
    const wasAway = now - this.heardAt > GAP_MS;
    this.heardAt = now;
    if (this.closing) return;
    this.quiet = current.isInPhrase ? 0 : this.quiet + samples.length;
    if (wasAway) this.stop();
    else if (this.quiet >= QUIET) this.stop("quiet");
    else if (current.size >= LONGEST) this.stop("long");
    // Quick to grow and slow to go, or it would flicker with every syllable.
    else this.show({ level: this.now.isOver ? 0 : Math.min(1, Math.max(loudness(samples) * LOUD, this.now.level * FADE)), hasSpoken: this.now.hasSpoken || current.isTalking });
  }

  /** And it ends here. */
  end(why?: Talking["why"]): void {
    const { current } = this;
    this.current = undefined;
    current?.finish();
    this.show({ phase: "off", staysOn: false, level: 0, why });
  }

  close(): void {
    void this.microphone?.stop();
    this.unsubscribe();
    clearTimeout(this.timer);
    for (const { timer } of this.done.values()) clearTimeout(timer);
    for (const each of this.carriers.values()) each.close();
    for (const release of this.releases.values()) release();
  }

  /** Goes on with memos that were cut off. One that another tab is busy with is left to that tab. */
  private async recover(): Promise<void> {
    for (const memo of await this.options.shelf.all()) {
      const release = await lockOn(memo.id);
      if (!release) continue;
      this.releases.set(memo.id, release);
      await this.carrierFor(memo).resume();
    }
    // Return waits for these too.
    this.show({});
  }

  private carrierFor(memo: Memo): Carrier {
    const { store, shelf, onHeard, retryMs = RETRY_MS } = this.options;
    const carrier = new Carrier(memo, {
      store,
      shelf,
      retryMs,
      // They are in the order he began them, and one is gone once all of it is in its field.
      isNext: () => [...this.carriers.values()].find((each) => each.memo.box === memo.box) === carrier,
      onHeard: ({ id, box, startedAt }, index, { from, to, pieces = [] }, text) => {
        const at = (samples: number) => Math.round(startedAt + (samples / RATE) * 1000);
        const said = pieces.map((piece) => ({ ...piece, from: at(piece.from), to: at(piece.to) }));
        // A phrase has a longer silence at its end than its last piece.
        return onHeard({ memoId: id, index, text, box, from: said[0]?.from ?? at(from), to: said.at(-1)?.to ?? at(to), ...(said.length > 1 && { times: timesOf(text, said) }) });
      },
      onChange: () => this.show({}),
      onDone: (isSaved) => this.forget(carrier, isSaved),
      onMissing: () => {
        this.missing.add(memo.box);
        this.show({});
      },
    });
    this.carriers.set(memo.id, carrier);
    return carrier;
  }

  /** All of it is in its field. The recording goes a little later, and one whose words aren't saved comes again at the next start. */
  private forget(carrier: Carrier, isSaved = true): void {
    const { id, box, phrases } = carrier.memo;
    if (!this.carriers.delete(id)) return;
    carrier.close();
    this.show({});
    // Whatever he said after it may be here already.
    for (const each of [...this.carriers.values()]) if (each.memo.box === box) each.collect();
    if (!isSaved) return;
    if (phrases.some(({ text }) => text)) this.done.set(id, { box, timer: setTimeout(() => this.remove(id), this.keptFor(carrier)) });
    else this.remove(id);
  }

  /** Counted from when he stopped talking, or a recording would start over each time he opens the app. */
  private keptFor({ memo, size }: Carrier): number {
    const over = memo.startedAt + (size / SAMPLE_BYTES / RATE) * 1000;
    return Math.max(0, over + (this.options.keptMs ?? KEPT_MS) - Date.now());
  }

  /** None of his voice stays on this device. */
  private remove(id: string): void {
    clearTimeout(this.done.get(id)?.timer);
    this.done.delete(id);
    void this.options.shelf.remove(id).then((isGone) => isGone && this.options.onRemoved?.(id));
    this.releases.get(id)?.();
    this.releases.delete(id);
  }

  private show(update: Partial<Memos["now"]>): void {
    this.now = { ...this.now, ...update };
    clearTimeout(this.timer);
    const left = stuckAt([...this.carriers.values()]) - Date.now();
    if (left > 0 && left < Number.POSITIVE_INFINITY) this.timer = setTimeout(() => this.show({}), left);
    for (const listener of [...this.listeners]) listener();
  }
}

/** When he has waited too long for the oldest of these. Never, when nothing is on its way. */
const stuckAt = (carriers: readonly Carrier[]): number => Math.min(...carriers.map(({ waitingSince }) => waitingSince ?? Number.POSITIVE_INFINITY)) + STUCK_MS;

/** Makes this tab the one that looks after a memo. Undefined when another tab does. The browser lets go when a tab is gone. */
function lockOn(memoId: string): Promise<(() => void) | undefined> {
  if (!hasLocks()) return Promise.resolve(() => undefined);
  return new Promise((resolve) => {
    void navigator.locks.request(`alm-memo:${memoId}`, { ifAvailable: true }, (lock) => {
      if (!lock) return resolve(undefined);
      return new Promise<void>((release) => resolve(release));
    });
  });
}
