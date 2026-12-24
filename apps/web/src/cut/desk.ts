import type { ProjectFilm } from "../player";
import { mergeCut, olderLine, olderThanNow, same, type Store, type Tie, tieLine } from "../store";
import type { FilmLook } from "../film";
import { cutsOf, renderForReview, saveEdit, setInBrandType } from "./actions";
import type { CardSection } from "./cards/styles";
import { rememberEdited } from "./last-edited";
import { cutRoomFilm } from "./edit/film";
import type { AssetOf } from "./edit/moves";
import type { Cut, Edit } from "./edit/shots";
import type { Bench, Making } from "./strip/bench";
import { asSeen, captionLine, cardLine, labelOf, type TypedAt, wordsAt, written } from "./typed-line";
import type { Caption } from "./words/captions";

/** A run of small changes, such as a fader on the move, is saved once it has been quiet this long. */
const SETTLE_MS = 350;

/** What he did, and the cut he was looking at. */
type Work = { start: Edit; mine: Edit };

/**
 * The cut on the table. It plays what he is doing while he does it, and saves each thing as one step.
 * Nothing in here renders React, so a drag costs a film and a repaint and no more.
 */
export class Desk implements Bench {
  readonly player: ProjectFilm["player"];
  private cutId: string | undefined;
  /** What his hand holds. It is saved when he lets go. */
  private drag: Work | undefined;
  /** A run of small changes that will be saved by itself. */
  private run: (Work & { cutId: string; label: string; timer: ReturnType<typeof setTimeout> }) | undefined;
  private shown: { edit: Edit } | undefined;
  private inputs: readonly unknown[] = [];
  /** The score that was last on the cut. */
  private score: { cutId: string; id: string | null } | undefined;
  private readonly listeners = new Set<() => void>();
  private stop: (() => void) | undefined;

  constructor(
    private readonly store: Store,
    private readonly projectFilm: ProjectFilm,
    /** Called when an edit had to go into a new cut. */
    private readonly onCut: (id: string) => void,
  ) {
    this.player = projectFilm.player;
  }

  /** Takes over the stage. Returns what to do when he leaves the room. */
  open(): () => void {
    this.stop = this.store.subscribe(() => this.update());
    const flush = () => this.flush();
    // Undo has to find the last run of small changes finished.
    const beforeUndo = (event: KeyboardEvent) => (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z" && this.flush();
    window.addEventListener("pagehide", flush);
    window.addEventListener("keydown", beforeUndo, { capture: true });
    this.update(true);
    void this.restoreWords();
    return () => {
      this.flush();
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("keydown", beforeUndo, { capture: true });
      this.stop?.();
      this.stop = undefined;
      this.projectFilm.playInstead();
      const { cut } = this;
      // Out of reach, it is asked for the next time.
      if (cut) void renderForReview(this.store, cut.id).catch(() => undefined);
    };
  }

  show(cutId: string | undefined): void {
    if (cutId === this.cutId) return;
    this.flush();
    this.cutId = cutId;
    this.drag = undefined;
    this.update(true);
  }

  get cut(): Cut | undefined {
    const { projectId } = this.projectFilm;
    return this.store.get("cut", this.cutId) ?? cutsOf(this.store, projectId)[0];
  }

  /** What is on the strip now, saved or not. */
  get edit(): Edit | undefined {
    return this.shown?.edit ?? this.cut?.data;
  }

  get fps(): number {
    return this.cut?.data.format.fps ?? 24;
  }

  readonly assetOf: AssetOf = (id) => this.store.get("asset", id)?.data;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly preview = (make: Making | null, held?: Edit): void => {
    this.flush();
    const start = this.drag?.start ?? held ?? this.cut?.data;
    this.drag = make && start ? { start, mine: make(start) } : undefined;
    this.update(true);
  };

  readonly commit = (label: string, make: Making, replay?: number): void => {
    this.flush();
    const { drag, cut } = this;
    this.drag = undefined;
    if (cut) {
      const start = drag?.start ?? cut.data;
      this.save(cut.id, label, { start, mine: make(start) });
    }
    if (replay !== undefined) this.player.playFrom(replay);
  };

  /** One finished change to the cut. Nothing is saved when it changes nothing. */
  readonly change = (label: string, make: Making, replay?: number): boolean => {
    this.flush();
    const { cut } = this;
    if (!cut) return false;
    const mine = make(cut.data);
    if (mine === cut.data) return false;
    this.save(cut.id, label, { start: cut.data, mine });
    if (replay !== undefined) this.player.playFrom(replay);
    return true;
  };

  /** Sets this cut's words in the brand's type. An approved one goes on in the next version. */
  readonly dress = (look: FilmLook): void => {
    this.flush();
    const { cut } = this;
    if (!cut) return;
    const into = setInBrandType(this.store, cut, look);
    if (into !== cut.id) {
      this.cutId = into;
      this.onCut(into);
    }
    this.update(true);
  };

  /** One of many small changes in a row. It plays at once, and the run is saved as one step. */
  readonly nudge = (label: string, make: Making): void => {
    if (this.cut) this.carryOn(label, make, this.cut.data);
  };

  /** Adds to the run, or starts one from what he was looking at. */
  private carryOn(label: string, make: Making, seen: Edit): void {
    if (this.run && this.run.label !== label) this.flush();
    const { cut, run } = this;
    if (!cut) return;
    clearTimeout(run?.timer);
    this.run = { cutId: cut.id, label, start: run?.start ?? seen, mine: make(run?.mine ?? seen), timer: setTimeout(() => this.flush(), SETTLE_MS) };
    this.update(true);
  }

  /**
   * Words typed on a card. They are on this device before they are saved. `seen` is the card as it was
   * on his screen, because another device may have changed it since, down to which lines it has.
   */
  readonly type = (seen: CardSection, slot: string, words: string): void => this.typeLine(cardLine(seen, slot, words));

  /** The same for a caption. */
  readonly rewordCaption = (seen: Caption, words: string): void => this.typeLine(captionLine(seen, words));

  private typeLine(line: TypedAt): void {
    const { cut } = this;
    if (!cut) return;
    this.store.typed.keep({ cutId: cut.id, ...line, says: wordsAt(cut.data, line) });
    this.carryOn(labelOf(line), (edit) => written(edit, line, this.fps), asSeen(cut.data, line));
  }

  /** Saves a run of small changes now. */
  flush(): void {
    const { run } = this;
    if (!run) return;
    clearTimeout(run.timer);
    this.run = undefined;
    this.save(run.cutId, run.label, run);
  }

  /** Words he was typing when the app went away go back where they were. They wait when that is gone. */
  private async restoreWords(): Promise<void> {
    const { store } = this;
    const lines = await store.typed.take((line) => {
      const cut = store.get("cut", line.cutId);
      return cut !== undefined && wordsAt(cut.data, line) !== undefined;
    });
    // He has left the room. They are here when he comes back.
    if (!this.stop) return;
    /** Where an approved cut goes on, so it gets one new version. */
    const next = new Map<string, string>();
    const isOlder = olderThanNow(lines, (line) => {
      const cut = store.get("cut", line.cutId);
      return cut && wordsAt(cut.data, line);
    });
    // One at a time, in the order he wrote them. Two tabs can have left the same line, and the newest words are the last.
    for (const line of lines) {
      const { cutId } = line;
      const now = store.get("cut", next.get(cutId) ?? cutId);
      if (!now) continue;
      const says = wordsAt(now.data, line);
      if (isOlder(line, says)) {
        // The cut goes back as it was and not line by line, because a caption knows when each of its words is said.
        const { sections, captions } = now.data;
        const into = this.save(now.id, labelOf(line), { start: now.data, mine: written(now.data, line, now.data.format.fps) });
        const under = store.get("cut", into)?.data;
        if (under) this.save(into, labelOf(line), { start: under, mine: { ...under, sections, ...(captions && { captions }) } });
        next.set(cutId, into);
        store.typed.letGo([line]);
        store.say(olderLine(line.words, says));
        continue;
      }
      const start = asSeen(now.data, line);
      next.set(cutId, this.save(now.id, labelOf(line), { start, mine: written(start, line, now.data.format.fps) }));
      store.typed.letGo([line]);
    }
  }

  /** Puts what he did together with what the cut has become meanwhile, and saves it as one step. Returns the cut it is in. */
  private save(cutId: string, label: string, { start, mine }: Work): string {
    const cut = this.store.get("cut", cutId);
    if (!cut) return cutId;
    const { edit, ties } = together({ start, mine }, cut.data);
    const line = tieLine(ties);
    let into = cutId;
    // An approved cut would get a next version for nothing.
    if (!same(edit, editOf(cut.data))) {
      const saved = saveEdit(this.store, cut, label, edit);
      into = saved.cutId;
      rememberEdited(this.projectFilm.projectId, saved.cutId);
      if (saved.cutId !== cutId && this.cutId === cutId) {
        this.cutId = saved.cutId;
        this.onCut(saved.cutId);
      }
    }
    if (line) this.store.say(line);
    this.letGoOfWords(cutId, edit);
    this.update(true);
    return into;
  }

  /** Words need no second copy once the store has them. */
  private letGoOfWords(cutId: string, edit: Edit): void {
    this.store.typed.letGo(this.store.typed.on(cutId).filter((line) => wordsAt(edit, line) === line.words));
  }

  /** When undo or another device puts another score on the cut, it plays, unless he is trying one that isn't on it. */
  private followScore(cut: Cut | undefined): void {
    const before = this.score;
    const now = cut && { cutId: cut.id, id: cut.data.mix.activeScoreId ?? null };
    this.score = now;
    if (!now || before?.cutId !== now.cutId || before.id === now.id) return;
    if (this.player.getState().scoreId === before.id) this.player.setScore(now.id);
  }

  private update(force = false): void {
    const { store, projectFilm, cut } = this;
    const { projectId } = projectFilm;
    // The store hands back the same lists until something in them changes.
    const inputs = [cut, store.list("scene", projectId), store.list("beat", projectId), store.list("asset")];
    if (!force && inputs.every((input, index) => input === this.inputs[index])) return;
    this.inputs = inputs;
    // He sees the cut as it is now, with what is in his hands on top.
    const work = this.drag ?? this.run;
    this.shown = cut && work ? together(work, cut.data) : undefined;
    const shown = cut && this.shown ? { ...cut, data: { ...cut.data, ...this.shown.edit, sections: [...this.shown.edit.sections] } } : cut;
    projectFilm.playInstead(shown && cutRoomFilm(shown, projectFilm.entities()));
    this.followScore(cut);
    for (const listener of [...this.listeners]) listener();
  }
}

/** What he did, on the cut as it is now. Mostly nobody else was there, and a drag asks for every frame. */
function together({ start, mine }: Work, now: Edit): { edit: Edit; ties: readonly Tie[] } {
  if (start === now) return { edit: editOf(mine), ties: [] };
  const { cut, ties } = mergeCut(editOf(start), editOf(mine), editOf(now));
  return { edit: cut, ties };
}

const editOf = ({ sections, mix, signs, captions }: Edit): Edit => ({ sections, mix, ...(signs && { signs }), ...(captions && { captions }) });
