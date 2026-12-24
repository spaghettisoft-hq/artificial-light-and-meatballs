import { setAtWork } from "./at-work";
import {
  clampFrame,
  type Film,
  lastStarting,
  type Media,
  remapFrame,
  type Span,
  type TrackSetting,
} from "../film";
import { playsAloud } from "../media/own-sound";
import { AudioEngine } from "./audio/engine";
import type { Peaks } from "../media/loudness";
import { endsSoon, type ResolveUrl } from "./audio/plan";
import { MasterClock } from "./clock";
import { Emitter } from "./emitter";
import { type DeckOptions, PictureDeck } from "./picture/deck";
import { type Pass, passEnd, type PassOptions, planPass, positionAt } from "./transport";

export type PlayerStatus = "paused" | "playing" | "waiting" | "ended";

/** Everything that changes rarely. The frame changes constantly, so it has its own feed. */
export type PlayerState = {
  film: Film | undefined;
  status: PlayerStatus;
  /** 1 is normal. Negative runs backwards. */
  rate: number;
  looping: boolean;
  /** In and out points, or the part being looped. */
  range: Span | undefined;
  scoreId: string | null;
  tracks: ReadonlyMap<string, TrackSetting>;
  volume: number;
  muted: boolean;
};

export type PlayerOptions = {
  /** Turns an asset into a URL. The default is `/media/{sha256}`, using a proxy for pictures. */
  resolve?: ResolveUrl;
  /** Presentations stop at a cue until `advance()`. On unless you turn it off. */
  waitForCues?: boolean;
};

export type FramePreview = { show: (frame: number) => void; dispose: () => void };

/** Gives the audio thread time to start everything on the same sample. */
const LEAD_SECONDS = 0.04;
/** Loops plan their next lap this far ahead. */
const LAP_SECONDS = 0.6;
/** Keeps sound topped up when the page is hidden and frames stop. */
const PUMP_MS = 200;
const SHUTTLE = [1, 2, 4];

export const mediaUrl: ResolveUrl = (media: Media, _id, use) => {
  if (use === "poster" || use === "peaks") return `/media/${media[use]}`;
  // WebKit hears only the first part of a long video, so its sound comes from a file of its own.
  const copy = use === "sound" ? (media.sound ?? media.proxy) : media.proxy;
  return `/media/${copy ?? media.sha256}`;
};

/**
 * The one player. Give it a film and somewhere to draw, and press play.
 *
 * Picture and sound follow one clock. Calling `setFilm` again while it plays keeps
 * the playhead on the same moment of the same line.
 */
export class FilmPlayer {
  readonly onFrame: Emitter<number>["on"];
  readonly onPicture: Emitter<number>["on"];

  private readonly clock = new MasterClock();
  private readonly audio: AudioEngine;
  private readonly resolve: ResolveUrl;
  private readonly waitForCues: boolean;
  private readonly decks = new Map<PictureDeck, Film | undefined>();
  private readonly states = new Emitter<void>();
  private readonly frames = new Emitter<number>();
  private readonly pictures = new Emitter<number>();

  private leaveAloud: () => void = () => undefined;
  private passes: Pass[] = [];
  /** Where it is when nothing is moving. */
  private rest = 0;
  private lastFrame = -1;
  private raf = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private disposed = false;
  private state: PlayerState = {
    film: undefined,
    status: "paused",
    rate: 1,
    looping: false,
    range: undefined,
    scoreId: null,
    tracks: new Map(),
    volume: 1,
    muted: false,
  };

  constructor({ resolve = mediaUrl, waitForCues = true }: PlayerOptions = {}) {
    this.resolve = resolve;
    this.waitForCues = waitForCues;
    this.onFrame = this.frames.on;
    this.onPicture = this.pictures.on;
    this.audio = new AudioEngine(this.clock, (film, id) => {
      const media = film.media[id];
      return media && this.resolve(media, id, "sound");
    }, (media, id) => this.resolve(media, id, "peaks"));
    this.audio.buffers.onLoad = after(this.audio.buffers.onLoad, () => this.states.emit());
    // When audio takes over the clock, slide the plan along with it.
    this.clock.onJump = (seconds) => {
      for (const pass of this.passes) pass.start += seconds;
    };
    this.audio.onDesk = (node) => {
      this.leaveAloud = playsAloud({ node, isPlaying: () => this.state.status === "playing", hush: () => this.pause() });
    };
    this.unlockOnGesture();
  }

  // ---- What it is doing ----

  readonly subscribe = (listener: () => void): (() => void) => this.states.on(listener);
  readonly getState = (): PlayerState => this.state;

  /** The whole frame on screen. */
  get frame(): number {
    const { film } = this.state;
    return film ? clampFrame(film, Math.floor(this.position)) : 0;
  }

  /** The exact place, between frames too. For a playhead that glides. */
  get position(): number {
    return this.positionAt(this.heard());
  }

  private positionAt(time: number): number {
    const pass = this.currentPass(time);
    if (!pass) return this.rest;
    const position = positionAt(pass, time);
    // It stops just past its last frame, and that is the first one of the next slide. He isn't there yet.
    const end = pass.rate > 0 ? Math.max(pass.from, pass.to - 0.001) : Number.POSITIVE_INFINITY;
    const last = (this.state.film?.frames ?? 1) - 0.001;
    return Math.min(last, end, Math.max(0, position));
  }

  // ---- Film ----

  /**
   * Shows a film. An edit of the same film keeps the playhead on the same moment.
   * Pass `keepFrame` to swap to a different film at the same frame.
   */
  setFilm(film: Film, { keepFrame = false } = {}): void {
    const { film: before, scoreId } = this.state;
    if (film === before) return;
    // One reading of the clock. Two would shift the sound by the time between them.
    const time = this.heard();
    const position = this.positionAt(time);
    const fraction = position - Math.floor(position);
    const known = film.scores.some(({ id }) => id === scoreId);
    const score = before && known ? scoreId : film.activeScoreId;
    const sameFilm = before !== undefined && (keepFrame || before.id === film.id);
    const whole = sameFilm ? remapFrame(before, film, Math.floor(position)) : 0;
    this.state = {
      ...this.state,
      film,
      scoreId: score,
      range: sameFilm ? this.remapRange(before, film) : undefined,
      looping: sameFilm && this.state.looping,
    };
    this.audio.setFilm(film, score);
    for (const [deck, own] of this.decks) if (!own) deck.setFilm(film);
    if (this.passes.length && film.frames > 0) {
      if (sameFilm) this.replan(whole + fraction, time);
      else this.begin(0);
    } else {
      this.rest = whole;
      this.passes = [];
      this.halt();
      this.audio.setPasses([], whole);
      const nothing = film.frames === 0;
      if (this.state.status === "ended" || !sameFilm || nothing) this.settle("paused");
    }
    this.lastFrame = -1;
    this.states.emit();
    this.refresh();
  }

  /** Draws into an element. Give it its own film to show something else in step. */
  attach(host: HTMLElement, film?: Film, options?: DeckOptions): PictureDeck {
    const deck = new PictureDeck(host, this.resolve, options);
    const shown = film ?? this.state.film;
    this.decks.set(deck, film);
    if (shown) deck.setFilm(shown);
    deck.onPicture = (frame) => {
      if (deck === this.lead) this.pictures.emit(frame);
    };
    this.refresh();
    return deck;
  }

  /** Changes what an attached element shows, without a flash. */
  show(deck: PictureDeck, film: Film): void {
    if (!this.decks.has(deck)) return;
    this.decks.set(deck, film);
    deck.setFilm(film);
    this.refresh();
  }

  detach(deck: PictureDeck): void {
    this.decks.delete(deck);
    deck.dispose();
  }

  /** A small picture that shows any frame on request and ignores the playhead. */
  preview(host: HTMLElement): FramePreview {
    const deck = new PictureDeck(host, this.resolve, { slots: 2, ahead: 0 });
    let film: Film | undefined;
    return {
      show: (frame) => {
        const now = this.state.film;
        if (!now) return;
        if (now !== film) deck.setFilm(now);
        film = now;
        deck.update({ time: 0, position: clampFrame(now, frame), passes: [] });
      },
      dispose: () => deck.dispose(),
    };
  }

  // ---- Playing ----

  /** Call this from a click or key press the first time, so the browser allows sound. */
  play(rate = 1): void {
    const { film, status } = this.state;
    if (!film || film.frames < 1 || this.disposed) return;
    this.audio.unlock();
    if (status === "waiting" && rate > 0) {
      this.advance();
      return;
    }
    const range = this.playable(film);
    const last = range.at + range.frames - 1;
    const at = this.position;
    const spent = rate > 0 ? Math.floor(at) >= last : Math.floor(at) <= range.at;
    const outside = this.state.range && (at < range.at || at > last + 1);
    const start = spent || outside ? (rate > 0 ? range.at : last) : at;
    this.state = { ...this.state, rate };
    this.begin(start);
  }

  pause(): void {
    if (!this.passes.length) {
      if (this.state.status === "waiting") this.settle("paused");
      return;
    }
    const seen = this.lead?.seenPosition;
    const at = this.position;
    // Stop on the frame the eye is on, if that is where we think we are.
    this.stopAt(seen !== undefined && Math.abs(seen - at) < 1.6 ? seen : Math.floor(at));
    this.settle("paused");
  }

  toggle(): void {
    if (this.state.status === "playing") this.pause();
    else this.play();
  }

  /** Moves the playhead. If it was playing it carries on from there. */
  seek(frame: number): void {
    const { film, status } = this.state;
    if (!film) return;
    const whole = clampFrame(film, frame);
    if (status === "playing") {
      this.replan(whole, this.clock.now() - this.clock.latency + LEAD_SECONDS);
    } else {
      this.rest = whole;
      this.audio.setPasses([], whole);
      if (status !== "paused") this.settle("paused");
    }
    this.refresh();
  }

  step(frames: number): void {
    if (this.state.status === "playing") this.pause();
    this.seek(this.frame + frames);
  }

  /** Plays from a little before a moment, to hear how it lands. */
  playFrom(frame: number, secondsBefore = 2): void {
    const { film } = this.state;
    if (!film) return;
    this.audio.unlock();
    const start = clampFrame(film, frame - secondsBefore * film.fps);
    this.state = { ...this.state, rate: 1 };
    this.begin(start);
  }

  /** J and L. Each press in the same direction goes faster: 1, 2, 4. */
  shuttle(direction: 1 | -1): void {
    const { rate, status } = this.state;
    const same = status === "playing" && Math.sign(rate) === direction;
    const step = same ? SHUTTLE.indexOf(Math.abs(rate)) + 1 : 0;
    this.play(direction * (SHUTTLE[Math.min(step, SHUTTLE.length - 1)] ?? 1));
  }

  /** Goes on past a cue. Does nothing when it is not waiting. */
  advance(): void {
    const { film, status } = this.state;
    if (!film || status !== "waiting") return;
    this.audio.unlock();
    const next = Math.floor(this.rest) + 1;
    if (next >= film.frames) this.settle("ended");
    else this.begin(next);
  }

  // ---- Range ----

  /** Repeats part of the film. Pass nothing to stop repeating. */
  loop(range?: Span): void {
    this.setRange(range, range !== undefined);
    if (range) {
      const at = this.position;
      if (at < range.at || at >= range.at + range.frames) this.seek(range.at);
    }
  }

  setIn(frame = this.frame): void {
    const { film, range } = this.state;
    if (!film) return;
    const end = range ? range.at + range.frames : film.frames;
    const at = clampFrame(film, frame);
    this.setRange({ at, frames: (end > at ? end : film.frames) - at }, this.state.looping);
  }

  setOut(frame = this.frame): void {
    const { film, range } = this.state;
    if (!film) return;
    const end = clampFrame(film, frame) + 1;
    const at = range && range.at < end ? range.at : 0;
    this.setRange({ at, frames: end - at }, this.state.looping);
  }

  clearRange(): void {
    this.setRange(undefined, false);
  }

  setLooping(looping: boolean): void {
    this.setRange(this.state.range, looping);
  }

  // ---- Sound ----

  /** Changes the score under whatever is playing, with no gap. Null for none. */
  setScore(scoreId: string | null): void {
    this.state = { ...this.state, scoreId };
    this.audio.setScore(scoreId);
    this.states.emit();
  }

  setTrack(trackId: string, setting: TrackSetting): void {
    const tracks = new Map(this.state.tracks);
    tracks.set(trackId, { ...tracks.get(trackId), ...setting });
    this.state = { ...this.state, tracks };
    this.audio.setTracks(tracks);
    this.states.emit();
  }

  setVolume(volume: number): void {
    this.state = { ...this.state, volume: Math.min(1, Math.max(0, volume)), muted: false };
    this.audio.setVolume(this.state.volume);
    this.states.emit();
  }

  setMuted(muted: boolean): void {
    this.state = { ...this.state, muted };
    this.audio.setVolume(muted ? 0 : this.state.volume);
    this.states.emit();
  }

  /** The loudness of an asset over time, once it has loaded. */
  peaks(assetId: string): Peaks | undefined {
    const { film } = this.state;
    const media = film?.media[assetId];
    return media && this.audio.peaks(media, assetId);
  }

  /** The final mix, for a meter. Undefined until sound is unlocked. */
  get output(): AudioNode | undefined {
    return this.audio.output;
  }

  /** Whether sound really comes out. A browser holds it back until somebody touches the page. */
  get isAudible(): boolean {
    return this.audio.unlocked;
  }

  /** Health numbers, for tests and for a curious developer. */
  get stats(): { voices: number; loading: number; late: number; drift: number | undefined } {
    const { lead, audio } = this;
    return {
      voices: audio.activeVoices,
      loading: audio.loading,
      late: lead?.late ?? 0,
      drift: lead?.drift,
    };
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    setAtWork(this, false);
    cancelAnimationFrame(this.raf);
    clearInterval(this.timer);
    this.gestures.abort();
    for (const deck of this.decks.keys()) deck.dispose();
    this.decks.clear();
    this.leaveAloud();
    this.audio.dispose();
    this.states.clear();
    this.frames.clear();
    this.pictures.clear();
  }

  // ---- Inside ----

  private readonly gestures = new AbortController();

  /** The deck that speaks for the picture: the first one showing the player's own film. */
  private get lead(): PictureDeck | undefined {
    for (const [deck, film] of this.decks) if (!film) return deck;
    return this.decks.keys().next().value;
  }

  /** Clock time of the sound reaching the ear right now. */
  private heard(): number {
    return this.clock.now() - this.clock.latency;
  }

  private currentPass(time: number): Pass | undefined {
    return this.passes.find((pass) => time < passEnd(pass)) ?? this.passes.at(-1);
  }

  private playable(film: Film): Span {
    return this.state.range ?? { at: 0, frames: film.frames };
  }

  private get passOptions(): PassOptions {
    const { film, looping } = this.state;
    const range = film ? this.playable(film) : { at: 0, frames: 0 };
    return { range, looping, waitForCues: this.waitForCues };
  }

  private begin(from: number): void {
    const lead = Math.max(LEAD_SECONDS, this.lead?.headStart ?? 0);
    this.replan(from, this.clock.now() - this.clock.latency + lead);
    this.settle("playing");
    this.run();
  }

  private replan(from: number, start: number): void {
    const { film, rate } = this.state;
    if (!film) return;
    this.passes = [planPass(film, from, start, rate, this.passOptions)];
    this.audio.setPasses(this.passes, from);
  }

  private stopAt(position: number): void {
    this.rest = position;
    this.passes = [];
    this.audio.setPasses([], position);
    this.halt();
    this.refresh();
  }

  private settle(status: PlayerStatus): void {
    if (this.state.status === status) return;
    setAtWork(this, status === "playing" || status === "waiting");
    this.state = { ...this.state, status, rate: status === "playing" ? this.state.rate : 1 };
    this.states.emit();
  }

  private setRange(range: Span | undefined, looping: boolean): void {
    this.state = { ...this.state, range, looping };
    const time = this.heard();
    if (this.passes.length) this.replan(this.positionAt(time), time);
    this.states.emit();
  }

  private remapRange(before: Film, after: Film): Span | undefined {
    const { range } = this.state;
    if (!range) return undefined;
    const at = remapFrame(before, after, range.at);
    const end = remapFrame(before, after, range.at + range.frames - 1) + 1;
    return { at, frames: Math.max(1, end - at) };
  }

  private run(): void {
    if (this.raf) return;
    const tick = (): void => {
      this.raf = requestAnimationFrame(tick);
      this.turn();
    };
    this.raf = requestAnimationFrame(tick);
    this.timer = setInterval(() => {
      if (document.hidden) this.turn();
      this.audio.pump(this.position);
    }, PUMP_MS);
  }

  private halt(): void {
    cancelAnimationFrame(this.raf);
    clearInterval(this.timer);
    this.raf = 0;
  }

  /** One step of playback: drop finished laps, plan the next, or come to a stop. */
  private turn(): void {
    const { film } = this.state;
    if (!film) return;
    const now = this.heard();
    while (this.passes.length > 1 && now >= passEnd(this.passes[0] as Pass)) this.passes.shift();
    const last = this.passes.at(-1);
    if (!last) return;
    if (last.then === "loop" && endsSoon(last, now, LAP_SECONDS)) {
      const { rate } = this.state;
      const from = this.playable(film).at;
      this.passes.push(planPass(film, from, passEnd(last), rate, this.passOptions));
      this.audio.setPasses(this.passes, this.position);
    } else if (last.then !== "loop" && now >= passEnd(last)) {
      this.stopAt(last.rate > 0 ? last.to - 1 : last.to);
      this.settle(last.then === "wait" ? "waiting" : last.rate > 0 ? "ended" : "paused");
      return;
    }
    this.refresh();
  }

  private refresh(): void {
    const time = this.heard();
    const position = this.positionAt(time);
    const moment = { time, position, passes: this.passes };
    for (const deck of this.decks.keys()) deck.update(moment);
    const frame = this.frame;
    if (frame === this.lastFrame) return;
    this.lastFrame = frame;
    this.frames.emit(frame);
  }

  /** Opens the sound on the first touch anywhere, so the first play has no delay. */
  private unlockOnGesture(): void {
    const { signal } = this.gestures;
    const unlock = (): void => this.audio.unlock();
    for (const type of ["pointerdown", "keydown", "touchend"]) {
      document.addEventListener(type, unlock, { signal, capture: true, passive: true });
    }
  }
}

/** Runs a second callback after an existing one. */
function after<T extends unknown[]>(
  first: ((...args: T) => void) | undefined,
  second: () => void,
): (...args: T) => void {
  return (...args) => {
    first?.(...args);
    second();
  };
}

/** The scene, beat and segment starts either side of a frame, for skipping. */
export function skipTarget(film: Film, frame: number, direction: 1 | -1): number {
  const spans = film.scenes;
  const here = lastStarting(spans, frame);
  if (!here) return frame;
  const index = spans.indexOf(here);
  if (direction > 0) return spans[index + 1]?.at ?? film.frames - 1;
  // A second press soon after a scene starts goes to the one before.
  return frame - here.at > film.fps / 2 ? here.at : (spans[index - 1]?.at ?? 0);
}
