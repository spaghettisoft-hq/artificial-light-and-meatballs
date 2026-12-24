import { type Click, clickAt, clicksOf, type Film, leadAt, type Pace, paceOf, VOICE_TRACK } from "../film";
import { Emitter } from "../player/emitter";
import type { FilmPlayer } from "../player/player";
import { TalkClock } from "./clock";
import { type Showing, TalkLink } from "./link";

/** While a window opens, the address moves the playhead to where it was. That is not him jumping. */
const SETTLED_MS = 1000;
const ANSWER_MS = 300;
/** A window that hears of a slide this late has only just opened, and joins it where it is by now. */
const LATE_MS = 250;

export type TalkState = {
  clicks: readonly Click[];
  /** The slide that is up. */
  index: number;
  black: boolean;
  isRunning: boolean;
  /** The audience has a window of its own. */
  hasAudience: boolean;
};

/**
 * A talk: a film that waits for him. The playhead is the only record of where he is, so the strip, the
 * address and an edit in another window all agree with it.
 */
export class Talk {
  readonly clock: TalkClock;
  private readonly link: TalkLink;
  private readonly changes = new Emitter<void>();
  private readonly stops: (() => void)[];
  private film: Film | undefined;
  private state: TalkState;
  private shownAt = 0;
  /** Something was moving when the lights went out. */
  private wasPlaying = false;
  private wasAudible = false;
  /** The playhead is being moved from here, not by the filmstrip. */
  private isMoving = false;
  private lastFrame = 0;
  private readonly openedAt = Date.now();
  /** Where he was in the middle of his talk, when the page went away. It beats an address that is a moment old. */
  private home: string | undefined;

  constructor(
    readonly player: FilmPlayer,
    projectId: string,
    private readonly role: "presenter" | "audience",
  ) {
    this.clock = new TalkClock(projectId);
    this.home = role === "presenter" ? this.clock.slide : undefined;
    this.state = { clicks: [], index: 0, black: false, isRunning: this.clock.isRunning, hasAudience: false };
    this.link = role === "audience" ? new TalkLink(projectId, () => player.isAudible) : new TalkLink(projectId);
    this.link.onShow = (showing) => this.follow(showing);
    this.link.onAudience = () => this.heardFromAudience();
    // Whichever window was here first knows where the talk is.
    this.link.onAsk = () => this.publish();
    player.clearRange();
    // He is the voice.
    player.setTrack(VOICE_TRACK, { muted: true });
    this.stops = [player.subscribe(() => this.read()), player.onFrame(() => this.read())];
    this.read();
  }

  close(): void {
    for (const stop of this.stops) stop();
    // He left the room himself, so where he goes next counts. A page that goes away never gets here.
    if (this.role === "presenter") this.clock.visit(this.home);
    this.link.close();
    this.player.pause();
    this.player.setTrack(VOICE_TRACK, { muted: false });
    if (this.state.hasAudience) this.player.setMuted(false);
    this.changes.clear();
  }

  readonly subscribe = this.changes.on;
  readonly getState = (): TalkState => this.state;

  get click(): Click | undefined {
    return this.state.clicks[this.state.index];
  }

  // ---- Moving ----

  /** The clicker. After a blackout the first press only brings the light back, so no slide is missed. */
  next(): void {
    if (this.state.black) this.setBlack(false);
    else this.go(this.state.index + 1);
  }

  back(): void {
    if (this.state.black) this.setBlack(false);
    else this.go(this.state.index - 1);
  }

  /** Shows a slide from its start. Past either end nothing happens. */
  go(index: number): void {
    const click = this.state.clicks[index];
    if (!click) return;
    const isOn = index > this.state.index;
    this.home = undefined;
    this.play(click, 0);
    this.set({ index, black: false });
    // He may forget to start the clock. The slide he has just reached is where it counts from.
    if (isOn && this.role === "presenter" && !this.clock.hasStarted) this.startClock();
    this.publish();
  }

  toggleBlack(): void {
    this.setBlack(!this.state.black);
  }

  private setBlack(black: boolean): void {
    this.dim(black);
    // The clip stood still in the dark, so it is not as far on as the clock says.
    if (!black) this.shownAt = Date.now() - this.played;
    this.publish();
  }

  private dim(black: boolean): void {
    if (black === this.state.black) return;
    // A clip waits in the dark with him. A slide that had finished must not start again.
    if (black) {
      this.wasPlaying = this.player.getState().status === "playing";
      this.player.pause();
    } else if (this.wasPlaying) this.player.play();
    this.set({ black });
  }

  private play({ at, frames }: Click, late: number): void {
    const { film } = this;
    if (!film) return;
    this.shownAt = Date.now() - late;
    this.isMoving = true;
    this.player.playFrom(Math.min(at + frames - 1, at + Math.floor((late / 1000) * film.fps)), 0);
    this.read();
    this.isMoving = false;
  }

  // ---- The clock ----

  toggleClock(): void {
    if (this.clock.isRunning) this.clock.pause();
    else this.startClock();
    this.set({ isRunning: this.clock.isRunning });
  }

  resetClock(): void {
    this.clock.reset(this.click?.id ?? "");
    this.changes.emit();
  }

  pace(wordsPerMinute: number, targetFrames?: number): Pace {
    return this.film ? paceOf(this.film, this.state.clicks, wordsPerMinute, targetFrames) : { starts: [], seconds: 0 };
  }

  /** Seconds ahead, or behind when negative. */
  lead(pace: Pace): number {
    const from = this.state.clicks.findIndex(({ id }) => id === this.clock.from);
    return leadAt(pace, this.state.index, this.clock.seconds + (pace.starts[from] ?? 0));
  }

  private startClock(): void {
    this.clock.start(this.click?.id ?? "");
    this.set({ isRunning: true });
  }

  // ---- The other window ----

  /** Says so when the sound has come on, or gone, in the audience's window. */
  checkSound(): void {
    const { isAudible } = this.player;
    if (isAudible === this.wasAudible) return;
    this.wasAudible = isAudible;
    this.link.sayHere();
  }

  private publish(): void {
    const { click, state } = this;
    if (click) this.link.show({ click: click.id, black: state.black, at: state.black ? Date.now() - this.played : this.shownAt });
  }

  /** How far into its slide the playhead is, in milliseconds. */
  private get played(): number {
    return this.film && this.click ? (Math.max(0, this.player.frame - this.click.at) / this.film.fps) * 1000 : 0;
  }

  private follow({ click: id, black, at }: Showing): void {
    const { clicks } = this.state;
    const index = clicks.findIndex((click) => click.id === id || click.beats.some((beat) => beat.id === id));
    const click = clicks[index];
    if (!click) return;
    if (index !== this.state.index || at > this.shownAt) {
      const isOn = index > this.state.index;
      const late = Date.now() - at;
      this.play(click, late > LATE_MS ? late : 0);
      this.shownAt = at;
      this.set({ index });
      if (isOn && this.role === "presenter" && !this.clock.hasStarted) this.startClock();
      // It was dark already, so nothing else would stop the clip.
      if (black && this.state.black) this.player.pause();
    }
    this.dim(black);
  }

  /** The sound belongs where the big picture is, and nowhere twice. */
  private heardFromAudience(): void {
    const { audience } = this.link;
    this.player.setMuted(audience?.hasSound === true);
    this.set({ hasAudience: audience !== undefined });
  }

  // ---- Inside ----

  private read(): void {
    const { film } = this.player.getState();
    if (!film) return;
    let { clicks } = this.state;
    const { frame } = this.player;
    const passed = frame - this.lastFrame;
    this.lastFrame = frame;
    const isEdit = film !== this.film;
    const isFirst = !this.film;
    if (isEdit) {
      this.film = film;
      clicks = clicksOf(film);
    }
    const index = clickAt(clicks, frame);
    const isNew = index !== this.state.index;
    this.set({ clicks, index });
    if (isFirst) this.arrive();
    if (this.stray()) return;
    if (this.role === "presenter" && clicks[index]) this.clock.visit(clicks[index].id);
    // A jump on the filmstrip. The audience goes along. Time passing by itself passes there too.
    const isJump = passed < 0 || passed > film.fps / 2 || this.player.getState().status !== "playing";
    if (!isNew || isEdit || this.isMoving || !isJump || this.role !== "presenter" || Date.now() - this.openedAt < SETTLED_MS) return;
    this.shownAt = Date.now() - ((frame - (clicks[index]?.at ?? frame)) / film.fps) * 1000;
    this.publish();
  }

  /** The slide that is up when the page opens moves too. Its words come in, and its clip plays. */
  private arrive(): void {
    const { click } = this;
    if (!click || this.player.frame >= click.at + click.frames - 1) return;
    this.player.playFrom(this.player.frame, 0);
    if (this.role === "audience") return;
    // Another window that has been here longer knows better, and answers within this time.
    setTimeout(() => {
      this.shownAt ||= Date.now() - this.played;
    }, ANSWER_MS);
  }

  /** Goes back to where he was. True while something else has just moved the playhead away from there. */
  private stray(): boolean {
    const { clicks, index } = this.state;
    if (!this.home || this.isMoving) return false;
    if (Date.now() - this.openedAt > SETTLED_MS) {
      this.home = undefined;
      return false;
    }
    const at = clicks.findIndex(({ id }) => id === this.home);
    const click = clicks[at];
    if (!click || at === index) return false;
    this.play(click, 0);
    this.shownAt = 0;
    return true;
  }

  private set(change: Partial<TalkState>): void {
    const next = { ...this.state, ...change };
    if (Object.entries(change).every(([key, value]) => this.state[key as keyof TalkState] === value)) return;
    this.state = next;
    this.changes.emit();
  }
}
