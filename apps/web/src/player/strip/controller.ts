import { type BeatSpan, boundaries, type Film, type Segment } from "../../film";
import { prefersReducedMotion } from "../../motion";
import type { ResolveUrl } from "../audio/plan";
import { observeSize } from "../observe-size";
import type { FilmPlayer } from "../player";
import type { GapChange, LengthChange } from "../trim";
import { type Bands, bandsFor, heightOf, paint, type Palette, readPalette, type Scenery } from "./paint";
import { Playhead } from "./playhead";
import { fitOf, type Grip, Retimer } from "./retimer";
import { gapNear, overrunNear, sceneUnder, Snapper } from "./snap";
import { Thumbs } from "./thumbs";
import type { StripGrip, StripPoint, StripTool } from "./tool";
import { StripView } from "./view";

/** What the pointer is over, for the parts of the strip that React draws. */
export type StripHover =
  | { type: "scene"; frame: number; x: number; title: string; number: number }
  | {
      type: "gap" | "length";
      /** The pause, or the length of the line. */
      frames: number;
      overrun: number;
      x: number;
      active: boolean;
      snapped: boolean;
      locked: boolean;
    }
  | { type: "words"; text: string; x: number; snapped: boolean };

export type StripEvents = {
  onGap?: ((change: GapChange) => void) | undefined;
  onLength?: ((change: LengthChange) => void) | undefined;
  onHover: (hover: StripHover | undefined) => void;
  /** Runs when frames map to different pixels, so anything drawn on top can follow. */
  onView: (toX: (frame: number) => number) => void;
};

type Parts = { root: HTMLElement; canvas: HTMLCanvasElement; playhead: HTMLElement; notch: HTMLElement };
type Scrub = {
  type: "scrub";
  resume: boolean;
  from: number;
  moved: boolean;
  /** Under a thumb the film moves and the playhead stays. */
  pull: { x: number; frame: number } | undefined;
  /** Pressed on a scene's name, so a click means its first frame. */
  name: number | undefined;
};
/** Something a room's own tool has hold of. */
type Held = { type: "tool"; grip: StripGrip; travel: number; back: number; fitted: boolean };
type Drag = Scrub | { type: "retime"; retimer: Retimer } | Held;

const REACH = 7;
const REACH_TOUCH = 16;
/** A flick has to be at least this fast, in pixels a second, to keep going. */
const FLICK = 380;
const CLICK_PIXELS = 4;
const TAP_PIXELS = 8;
const IDLE_MS = 250;
/** Holding still this long lifts what is under the hand. So does pulling this far out of the strip. */
const HOLD_MS = 320;
const HOLD_SLACK = 5;
const PULL_OUT = 14;
/** A tool's small moves need at least this many pixels a frame, so the strip leans in. */
const FINE_SCALE = 3;
const EDGE = 48;
/** Under a thumb, a scene should be about this wide to start with. */
const TOUCH_SCENE = 72;

/**
 * Runs the filmstrip: input, movement and painting, at the display's own rate. React
 * only mounts it. The playhead is its own layer, so playing repaints nothing.
 */
export class StripController {
  readonly view = new StripView();
  /** Milliseconds spent painting, for tests. */
  readonly costs: number[] = [];
  private readonly playhead = new Playhead(this.view);
  private readonly context: CanvasRenderingContext2D | null;
  private readonly thumbs: Thumbs;
  private readonly snapper = new Snapper();
  private readonly listeners = new AbortController();
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private readonly coarse = matchMedia("(pointer: coarse)").matches;
  private readonly bands: Bands = bandsFor(this.coarse, this.coarse && matchMedia("(max-width: 640px)").matches);
  private palette: Palette;
  private film: Film | undefined;
  private marks: number[] = [];
  private marked: ReadonlySet<string> = new Set();
  private tool: StripTool | undefined;
  private letGoOfTool: (() => void) | undefined;
  private holding = 0;
  private pressed: StripPoint | undefined;
  private drag: Drag | undefined;
  private grip: Grip | undefined;
  /** Everything is measured from where the pinch began, so nothing can add up to a drift. */
  private pinch: { distance: number; middle: number; scale: number; frame: number } | undefined;
  private track: Array<{ time: number; x: number }> = [];
  private lastX = 0;
  private pointer: { x: number; y: number } | undefined;
  /** False once the director pans away during playback, until the playhead moves for another reason. */
  private follow = true;
  private sceneId: string | undefined;
  private dirty = true;
  private raf = 0;
  private last = 0;
  private idle = 0;
  private stops: Array<() => void> = [];
  private readonly themes = new MutationObserver(() => {
    this.palette = readPalette(this.parts.root);
    this.invalidate();
  });

  constructor(
    private readonly player: FilmPlayer,
    private readonly parts: Parts,
    resolve: ResolveUrl,
    private readonly events: StripEvents,
  ) {
    this.context = parts.canvas.getContext("2d");
    this.palette = readPalette(parts.root);
    this.thumbs = new Thumbs(resolve);
    this.thumbs.onLoad = () => this.invalidate();
    parts.root.style.height = `${heightOf(this.bands)}px`;
    this.listen();
  }

  /** Scenes to mark, such as the ones that differ from another cut. */
  setMarked(scenes: ReadonlySet<string>): void {
    this.marked = scenes;
    this.invalidate();
  }

  /** Gives a room its own hands on the strip, or takes them away. */
  setTool(tool: StripTool | undefined): void {
    if (tool === this.tool) return;
    this.dropTool();
    this.letGoOfTool?.();
    this.tool = tool;
    const { root, canvas } = this.parts;
    this.letGoOfTool = tool?.attach({
      view: this.view,
      bands: this.bands,
      root,
      canvas,
      isTouch: this.coarse,
      say: (words) => this.events.onHover(words && { type: "words", snapped: false, ...words }),
      invalidate: () => this.invalidate(),
    });
    this.invalidate();
  }

  setFilm(film: Film): void {
    const first = !this.film;
    this.film = film;
    this.marks = boundaries(film);
    const retiming = this.drag?.type === "retime" || this.drag?.type === "tool";
    this.view.resize(this.view.width, film.frames, retiming);
    // There is nothing to ease from yet.
    if (first) this.view.jump();
    // An edit moves the film under the playhead. They move together, with nothing to catch up.
    this.playhead.place(this.player.position);
    this.openForTouch();
    this.regrip();
    if (this.drag?.type === "retime") this.bend(this.drag.retimer, 0);
    this.invalidate();
  }

  invalidate(): void {
    this.dirty = true;
    this.wake();
  }

  zoomBy(factor: number): void {
    this.view.zoomBy(factor, this.view.toX(this.playhead.frame));
    this.wake();
  }

  fit(): void {
    this.view.fit();
    this.wake();
  }

  /** Where the playhead is drawn, and the frame it means. */
  get playheadAt(): { x: number; frame: number } {
    const { view, playhead } = this;
    return { x: view.centered ? view.width / 2 : playhead.x, frame: playhead.frame };
  }

  /** What is on it now, for somebody who has to know what lies where. */
  get shown(): { film: Film; frame: number; toFrame: (x: number) => number } | undefined {
    return this.film && { film: this.film, frame: this.player.frame, toFrame: (x) => this.view.toFrame(x) };
  }

  /** Pixel position of a frame now. */
  readonly toX = (frame: number): number => this.view.toX(frame);

  dispose(): void {
    cancelAnimationFrame(this.raf);
    clearTimeout(this.idle);
    clearTimeout(this.holding);
    this.letGoOfTool?.();
    this.listeners.abort();
    this.themes.disconnect();
    for (const stop of this.stops) stop();
    this.thumbs.dispose();
  }

  // ---- Listening ----

  private listen(): void {
    const { root } = this.parts;
    const { signal } = this.listeners;
    root.addEventListener("pointerdown", (event) => this.down(event), { signal });
    root.addEventListener("pointermove", (event) => this.move(event), { signal });
    root.addEventListener("pointerup", (event) => this.up(event), { signal });
    root.addEventListener("pointercancel", (event) => this.up(event), { signal });
    root.addEventListener("pointerleave", () => this.leave(), { signal });
    root.addEventListener("dblclick", (event) => this.zoomToScene(event), { signal });
    root.addEventListener("wheel", (event) => this.wheel(event), { signal, passive: false });
    this.listenForSafariPinch(root, signal);
    this.themes.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    let waves = 0;
    this.stops = [
      this.player.onFrame(() => {
        // Stepping or jumping should always end with the playhead in sight.
        if (this.player.getState().status !== "playing") this.follow = true;
        this.wake();
      }),
      this.player.subscribe(() => {
        if (this.player.getState().status === "playing" && !this.playing) this.follow = true;
        this.playing = this.player.getState().status === "playing";
        // Waveforms arrive in bursts. One repaint covers them.
        clearTimeout(waves);
        waves = window.setTimeout(() => this.invalidate(), 60);
      }),
      () => clearTimeout(waves),
      observeSize(root, () => this.measure()),
    ];
    this.measure();
  }

  private playing = false;
  /** Playback was interrupted by a scrub that is still coasting. */
  private resume = false;

  private measure(): void {
    const { root, canvas } = this.parts;
    const width = root.clientWidth;
    const ratio = Math.min(3, window.devicePixelRatio || 1);
    const height = heightOf(this.bands);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    this.context?.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.view.resize(width, this.film?.frames ?? 1);
    this.openForTouch();
    // The canvas is blank until it is drawn again, so do not wait for the next frame.
    this.paint();
    this.invalidate();
  }

  private opened = false;

  /**
   * On a phone the whole film at once is too small to touch, so start closer in. It waits until the
   * strip has a width and the film has its scenes. Either can come late. Once he has zoomed by hand,
   * the size is his.
   */
  private openForTouch(): void {
    const { view, playhead, film } = this;
    if (this.opened || !this.coarse || !film || view.width === 0 || !view.fitted) return;
    const average = (view.width - 10) / Math.max(1, film.scenes.length || film.segments.length);
    if (average >= TOUCH_SCENE) return;
    this.opened = true;
    view.centered = true;
    view.zoomTo((view.fitScale * TOUCH_SCENE) / average, view.width / 2);
    view.jump();
    view.centerOn(playhead.frame);
  }

  // ---- Pointer ----

  private down(event: PointerEvent): void {
    const { film, view, playhead } = this;
    if (!film || film.frames === 0 || event.button !== 0) return;
    const { x, y } = this.local(event);
    // Refused when the finger has already lifted. The move and up events still arrive here.
    if (event.isTrusted) this.parts.root.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, { x, y });
    this.pointer = { x, y };
    this.lastX = x;
    playhead.stop();
    this.resume = false;
    if (this.pointers.size === 2) {
      // The first finger was not scrubbing after all. A pause it had already moved is kept, as if
      // it had let go. It must not be left on screen without being saved.
      clearTimeout(this.holding);
      const { drag } = this;
      this.dropTool();
      this.drag = undefined;
      if (drag?.type === "retime") {
        this.finishRetime(drag.retimer, false, false);
      }
      this.show();
      const middle = this.middle();
      const frame = view.centered ? playhead.frame : view.toFrame(middle);
      // The fingers hold the zoom from here, whatever it was easing towards.
      view.pin(view.scale, frame, middle);
      this.pinch = { distance: this.spread(), middle, scale: view.scale, frame };
      return;
    }
    if (this.pointers.size > 2) return;
    const point = { x, y, touch: event.pointerType !== "mouse" };
    const held = this.tool?.at(point);
    if (held) {
      this.take(held, x);
      return;
    }
    // Under a thumb every pause is close by, and a scrub that landed on one would retime the film.
    const grip = point.touch ? undefined : this.gripAt(x, y, false);
    if (grip) {
      this.grab(grip, x);
      return;
    }
    // The stage shows the frame now, so the little preview steps aside.
    this.events.onHover(undefined);
    this.setGrip(undefined);
    const resume = this.player.getState().status === "playing";
    if (resume) this.player.pause();
    const pull = view.centered ? { x, frame: playhead.frame } : undefined;
    const name = y < this.bands.names ? sceneUnder(film.scenes, view.toFrame(x))?.at : undefined;
    this.drag = { type: "scrub", resume, from: x, moved: false, pull, name };
    this.pressed = point;
    this.holding = window.setTimeout(() => this.lift(point) || this.liftPause(point), HOLD_MS);
    this.track = [{ time: event.timeStamp, x }];
    this.snapper.release();
    if (!pull && name === undefined) this.scrubTo(x, event.altKey, true);
    this.show();
    this.wake();
  }

  private move(event: PointerEvent): void {
    const { x, y } = this.local(event);
    const held = this.pointers.has(event.pointerId);
    if (held) this.pointers.set(event.pointerId, { x, y });
    if (this.pinch) {
      // One finger that is still down after the other lifted has nothing to measure against.
      if (this.pointers.size > 1) this.pinchTo(this.pinch);
      return;
    }
    this.pointer = { x, y };
    const { drag } = this;
    if (drag?.type === "retime") {
      this.retime(drag.retimer, x - this.lastX, event.altKey);
    } else if (drag?.type === "tool") {
      const scale = drag.grip.isFine ? Math.max(this.view.scale, FINE_SCALE) : this.view.scale;
      drag.travel += (x - this.lastX) / scale;
      drag.grip.move({ point: { x, y, touch: event.pointerType !== "mouse" }, frames: drag.travel, free: event.altKey, scale });
      this.invalidate();
    } else if (drag) {
      if (this.pullsOut(x, y)) return;
      this.track.push({ time: event.timeStamp, x });
      if (this.track.length > 12) this.track.shift();
      drag.moved ||= Math.abs(x - drag.from) > (drag.pull ? TAP_PIXELS / 2 : CLICK_PIXELS);
      if (drag.pull) this.pullTo(drag.pull, x);
      else if (drag.name === undefined || drag.moved) this.scrubTo(x, event.altKey, false);
    } else if (event.pointerType === "mouse") {
      this.hover(x, y);
    }
    this.lastX = x;
  }

  // ---- A room's own tool ----

  /** Pulled straight out of the strip, a shot comes loose. Any other move is a scrub. */
  private pullsOut(x: number, y: number): boolean {
    const { pressed } = this;
    if (!pressed) return false;
    const [across, out] = [Math.abs(x - pressed.x), Math.abs(y - pressed.y)];
    if (Math.max(across, out) > HOLD_SLACK) clearTimeout(this.holding);
    return out > PULL_OUT && out > across && this.lift(pressed);
  }

  /** A thumb has to hold still on a pause to take it. */
  private liftPause({ x, y, touch }: StripPoint): void {
    const grip = touch && this.drag?.type === "scrub" ? this.gripAt(x, y, true) : undefined;
    if (!grip) return;
    this.drag = undefined;
    this.grab(grip, x);
    navigator.vibrate?.(8);
  }

  /** Turns a press on a picture into holding that picture. */
  private lift(point: StripPoint): boolean {
    clearTimeout(this.holding);
    const { bands, drag } = this;
    const isOnPicture = point.y >= bands.names && point.y < bands.names + bands.pictures;
    const grip = drag?.type === "scrub" && isOnPicture ? this.tool?.lift(point) : undefined;
    if (!grip) return false;
    this.take(grip, point.x);
    navigator.vibrate?.(8);
    return true;
  }

  private take(grip: StripGrip, x: number): void {
    const { view } = this;
    this.player.pause();
    this.setGrip(undefined);
    this.drag = { type: "tool", grip, travel: 0, back: view.scale, fitted: view.fitted };
    if (grip.isFine && view.scale < FINE_SCALE) view.zoomTo(FINE_SCALE, x);
    grip.begin();
    this.show();
    this.invalidate();
  }

  private letGo({ grip, fitted, back }: Held, finished: boolean): void {
    grip.end(finished);
    this.events.onHover(undefined);
    if (fitted) this.view.fit();
    else if (grip.isFine) this.view.zoomTo(back, this.view.toX(this.player.position));
    this.invalidate();
  }

  /** Something else took over, so whatever was held goes back. */
  private dropTool(): void {
    const { drag } = this;
    if (drag?.type !== "tool") return;
    this.drag = undefined;
    this.letGo(drag, false);
  }

  private up(event: PointerEvent): void {
    if (!this.pointers.delete(event.pointerId)) return;
    if (this.pinch) {
      if (this.pointers.size === 0) this.pinch = undefined;
      return;
    }
    const { drag } = this;
    this.drag = undefined;
    clearTimeout(this.holding);
    this.snapper.release();
    const finished = event.type === "pointerup";
    if (drag?.type === "tool") this.letGo(drag, finished);
    else if (drag?.type === "retime") this.finishRetime(drag.retimer, finished);
    else if (drag) this.finishScrub(drag, this.local(event).x, finished ? this.speed(event.timeStamp) : 0);
    this.show();
    this.wake();
  }

  private leave(): void {
    if (this.drag) return;
    this.pointer = undefined;
    this.setGrip(undefined);
    this.events.onHover(undefined);
  }

  /** Marks the strip as being handled, so the playhead can be drawn heavier. */
  private show(): void {
    const { root } = this.parts;
    if (this.drag) root.dataset.drag = this.drag.type;
    else delete root.dataset.drag;
  }

  /** Pixels a second over the last tenth of a second. A drag that stopped has none. */
  private speed(now: number): number {
    const recent = this.track.filter(({ time }) => now - time < 100);
    const first = recent[0];
    const last = recent.at(-1);
    if (!first || !last || now - last.time > 45 || last.time - first.time < 8) return 0;
    return ((last.x - first.x) / (last.time - first.time)) * 1000;
  }

  // ---- Moving through the film ----

  private get lastFrame(): number {
    return Math.max(0, (this.film?.frames ?? 1) - 1);
  }

  private scrubTo(x: number, free: boolean, landing: boolean): void {
    const { view, playhead, snapper } = this;
    const wanted = Math.min(this.lastFrame, Math.max(0, view.toFrame(x)));
    const before = snapper.held;
    const snapped = free ? wanted : snapper.snap(wanted, this.marks, view.scale);
    const frame = Math.min(this.lastFrame, free ? Math.floor(snapped) : snapped);
    const caught = snapper.held !== before;
    // Following the hand is exact. Only landing and crossing a mark have weight.
    if (landing || caught) playhead.jump(frame, prefersReducedMotion());
    else playhead.place(frame);
    if (caught && snapper.held !== undefined && !landing) this.tickAt(snapper.held);
    this.player.seek(Math.floor(frame));
    this.wake();
  }

  /** The film moves with the finger, under a playhead that stays put. */
  private pullTo(pull: { x: number; frame: number }, x: number): void {
    const { view, playhead } = this;
    const free = pull.frame - (x - pull.x) / view.scale;
    const before = playhead.frame;
    playhead.place(playhead.rubber(free, this.lastFrame));
    const crossed = this.marks.find((mark) => (before - mark) * (playhead.frame - mark) < 0);
    if (crossed !== undefined) this.tickAt(crossed);
    this.player.seek(Math.round(playhead.frame));
    this.wake();
  }

  private finishScrub(drag: Scrub, x: number, speed: number): void {
    const { playhead } = this;
    const still = prefersReducedMotion();
    if (!drag.moved && drag.name !== undefined) this.go(drag.name);
    else if (drag.pull && !drag.moved) this.go(this.view.toFrame(x));
    else if (playhead.frame < 0 || playhead.frame > this.lastFrame) playhead.springBack(this.lastFrame);
    else if (Math.abs(speed) > FLICK && !still) {
      const thumb = drag.pull !== undefined;
      playhead.flick(thumb ? -speed : speed, this.lastFrame, this.marks, this.snapper, thumb);
    } else if (drag.pull) {
      this.go(playhead.frame);
    }
    this.resume = drag.resume;
  }

  /** Jumps there. The picture is instant and the line glides after it. */
  private go(frame: number): void {
    const whole = Math.min(this.lastFrame, Math.max(0, Math.round(frame)));
    this.playhead.jump(whole, prefersReducedMotion());
    this.player.seek(whole);
    this.wake();
  }

  /** Lights a mark as the playhead crosses it. */
  private tickAt(frame: number): void {
    navigator.vibrate?.(4);
    const { notch } = this.parts;
    const x = this.view.centered ? this.view.width / 2 : this.view.toX(frame);
    notch.style.transform = `translateX(${x.toFixed(1)}px)`;
    if (typeof notch.animate !== "function") return;
    for (const old of notch.getAnimations()) old.cancel();
    notch.animate([{ opacity: 0.9 }, { opacity: 0 }], { duration: 260, easing: "ease-out" });
  }

  // ---- Zoom ----

  private wheel(event: WheelEvent): void {
    event.preventDefault();
    const { x } = this.local(event);
    if (event.metaKey || event.ctrlKey) {
      // A trackpad pinch arrives as ctrl and small steps. A wheel click is one large one.
      const strength = event.ctrlKey && !event.metaKey ? 0.012 : 0.0035;
      const step = Math.max(-120, Math.min(120, event.deltaY));
      this.view.zoomBy(Math.exp(-step * strength), this.view.centered ? this.view.width / 2 : x);
      // He is looking somewhere else now. Do not pull him back to the playhead.
      this.follow = false;
    } else if (this.view.centered) {
      const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      this.go(this.playhead.frame + (sideways ? event.deltaX : event.deltaY) / this.view.scale);
    } else {
      const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      this.view.panBy(sideways ? event.deltaX : event.deltaY);
      this.follow = false;
    }
    this.invalidate();
  }

  /** Two fingers zoom around the point between them, and move it too. */
  private pinchTo({ distance, middle, scale, frame }: NonNullable<StripController["pinch"]>): void {
    const { view, playhead } = this;
    const now = this.middle();
    view.pin(scale * (this.spread() / Math.max(1, distance)), frame, now);
    if (view.centered) {
      const wanted = frame - (now - middle) / view.scale;
      playhead.place(Math.min(this.lastFrame, Math.max(0, wanted)));
      this.player.seek(Math.round(playhead.frame));
    }
    this.follow = false;
    this.invalidate();
  }

  /** A double click fills the strip with one scene. Again, and the whole film is back. */
  private zoomToScene(event: MouseEvent): void {
    const { film, view, playhead } = this;
    const { x, y } = this.local(event);
    const scene = film && sceneUnder(film.scenes, view.toFrame(x));
    if (!scene || this.gripAt(x, y, false) || this.tool?.at({ x, y, touch: false })) return;
    const scale = (view.width * 0.84) / scene.frames;
    if (view.scale > scale * 0.9) view.fit();
    else view.show(scene.at, scale, view.width * 0.08);
    if (view.centered) playhead.place(playhead.frame);
    this.follow = false;
    this.wake();
  }

  /** Safari sends its own events for a trackpad pinch instead of a wheel. */
  private listenForSafariPinch(root: HTMLElement, signal: AbortSignal): void {
    type Gesture = UIEvent & { scale: number; clientX: number };
    let scale = 1;
    const handle = (name: string, react: (event: Gesture) => void): void => {
      root.addEventListener(
        name,
        (event) => {
          event.preventDefault();
          // On a phone the same pinch also arrives as two pointers.
          if (this.pointers.size === 0) react(event as Gesture);
        },
        { signal, passive: false },
      );
    };
    handle("gesturestart", () => {
      scale = 1;
    });
    handle("gesturechange", (event) => {
      this.view.zoomBy(event.scale / scale, event.clientX - root.getBoundingClientRect().left);
      scale = event.scale;
      this.follow = false;
      this.invalidate();
    });
    handle("gestureend", () => undefined);
  }

  // ---- Timing ----

  private gripAt(x: number, y: number, touch: boolean): Grip | undefined {
    const { film, view, bands, events } = this;
    if (!film || y < bands.names + bands.pictures) return undefined;
    const reach = touch ? REACH_TOUCH : REACH;
    const toX = (frame: number): number => view.toX(frame);
    const over = events.onLength && overrunNear(film, x, toX, reach);
    if (over) return { kind: "length", beat: over };
    const gap = events.onGap && gapNear(film, x, toX, reach);
    return gap && { kind: "gap", beat: gap };
  }

  private isLocked({ beat }: Grip): boolean {
    return this.film?.scenes.find(({ id }) => id === beat.sceneId)?.status === "approved";
  }

  private grab(grip: Grip, x: number): void {
    const { film } = this;
    if (!film) return;
    this.player.pause();
    this.setGrip(grip);
    // Show the picture the pause will hold, or the last one the line has.
    const { at, gap, frames } = grip.beat;
    this.player.seek(grip.kind === "gap" ? Math.max(0, at - gap - 1) : at + frames - 1);
    if (!this.isLocked(grip)) {
      this.drag = { type: "retime", retimer: new Retimer(this.view, film, grip, x) };
    }
    this.show();
    this.reportGrip();
    this.invalidate();
  }

  private retime(retimer: Retimer, pixels: number, free: boolean): void {
    const wasSnapped = retimer.snapped;
    const value = retimer.move(pixels, free);
    if (retimer.snapped && !wasSnapped) navigator.vibrate?.(4);
    if (value !== undefined) this.send(retimer, false);
    this.reportGrip();
    this.invalidate();
  }

  private send({ kind, beatId, value }: Retimer, done: boolean): void {
    if (kind === "gap") this.events.onGap?.({ beatId, gapFrames: value, done });
    else this.events.onLength?.({ beatId, frames: value, done });
  }

  /** Saves a change of timing, and plays it unless something else now has the hand. */
  private finishRetime(retimer: Retimer, finished: boolean, replay = true): void {
    const { film, view } = this;
    const grip = this.grip;
    const clicked = finished && !retimer.started;
    // A click on a voice that does not fit makes room for it.
    if (clicked && retimer.kind === "length" && grip) retimer.value = fitOf(grip.beat);
    retimer.finish(grip ? view.toX(grip.beat.at) : view.width / 2);
    if (retimer.changed) {
      this.send(retimer, true);
      const beat = film?.beats.find(({ id }) => id === retimer.beatId);
      if (beat && replay) this.player.playFrom(retimer.kind === "gap" ? beat.at - beat.gap : beat.at + beat.frames);
    }
    this.setGrip(undefined);
    this.events.onHover(undefined);
    this.invalidate();
  }

  private reportGrip(): void {
    const { grip, view, drag } = this;
    if (!grip) return;
    const { at, gap, frames, overrun = 0 } = grip.beat;
    const isGap = grip.kind === "gap";
    const retimer = drag?.type === "retime" ? drag.retimer : undefined;
    this.events.onHover({
      type: grip.kind,
      frames: isGap ? gap : frames,
      overrun,
      x: isGap ? (view.toX(at - gap) + view.toX(at)) / 2 : view.toX(at + frames + overrun / 2),
      active: retimer?.started ?? false,
      snapped: retimer?.snapped ?? false,
      locked: this.isLocked(grip),
    });
  }

  private setGrip(grip: Grip | undefined): void {
    const same = this.grip?.kind === grip?.kind && this.grip?.beat === grip?.beat;
    if (same) return;
    this.grip = grip;
    this.parts.root.style.cursor = !grip ? "" : this.isLocked(grip) ? "not-allowed" : "ew-resize";
    this.invalidate();
  }

  /** After an edit, holds on to the same beat in the new film. */
  private regrip(): void {
    const { grip, film } = this;
    if (!grip || !film) return;
    const beat: BeatSpan | undefined = film.beats.find(({ id }) => id === grip.beat.id);
    this.grip = beat && { ...grip, beat };
  }

  private hover(x: number, y: number): void {
    const { film, view } = this;
    if (!film) return;
    if (this.tool?.at({ x, y, touch: false })) {
      this.setGrip(undefined);
      this.parts.root.style.cursor = "ew-resize";
      this.events.onHover(undefined);
      return;
    }
    const grip = this.gripAt(x, y, false);
    if (!grip) this.parts.root.style.cursor = "";
    this.setGrip(grip);
    if (grip) {
      this.reportGrip();
      return;
    }
    const frame = Math.floor(view.toFrame(x));
    const scene = sceneUnder(film.scenes, frame);
    if (frame < 0 || frame >= film.frames) this.events.onHover(undefined);
    else {
      const { title = "", number = 0 } = scene ?? {};
      this.events.onHover({ type: "scene", frame, x, title, number });
    }
  }

  // ---- Every frame ----

  private wake(): void {
    // Moving the player from inside a turn calls back here. That turn books the next one.
    if (this.raf || this.turning) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.turn);
  }

  private turning = false;

  private readonly turn = (now: number): void => {
    this.raf = 0;
    this.turning = true;
    // The first frame after a rest counts as a whole one. With no time in it, a flick would
    // stand still for a moment as it leaves the hand.
    const seconds = this.last ? Math.min(0.05, Math.max(0.001, (now - this.last) / 1000)) : 1 / 60;
    this.last = now;
    const { view, playhead, drag } = this;
    const playing = this.player.getState().status === "playing";
    const before = view.scroll + view.scale;

    this.trackPlayer(playing);
    const coasted = playhead.tick(seconds);
    if (coasted !== undefined) this.player.seek(Math.round(coasted));
    if (this.resume && !playhead.isCoasting) {
      this.resume = false;
      this.player.play();
    }
    this.steer(seconds, playing);
    view.tick(seconds);
    if (view.centered) view.centerOn(playhead.drawn);
    if (drag?.type === "retime") this.bend(drag.retimer, seconds);
    // Holding a scrub at the edge rolls the film along with nothing else moving.
    const rolled = view.scroll + view.scale !== before;
    if (rolled) this.dirty = true;

    this.pickScene(Math.floor(playhead.frame));
    if (this.dirty) this.paint();
    this.placePlayhead();
    const busy = playing || playhead.moving || view.moving || rolled || this.dirty || this.isBending;
    this.turning = false;
    if (busy) this.raf = requestAnimationFrame(this.turn);
    this.rest(busy || drag !== undefined);
  };

  /** True while the edge being dragged is still easing into a snap. */
  private get isBending(): boolean {
    return this.drag?.type === "retime" && this.drag.retimer.moving;
  }

  private bend(retimer: Retimer, seconds: number): void {
    const { grip } = this;
    if (!grip) return;
    const { at, frames, gap } = grip.beat;
    const isGap = grip.kind === "gap";
    retimer.tick(seconds, isGap ? gap : frames, isGap ? at : at + frames);
    this.dirty = true;
    this.reportGrip();
  }

  /** Real thumbnails load once everything has been still for a moment. */
  private rest(busy: boolean): void {
    clearTimeout(this.idle);
    if (busy) this.thumbs.hold(true);
    else this.idle = window.setTimeout(() => this.thumbs.hold(false), IDLE_MS);
  }

  /** Playback moves the line exactly. Any other change of place was a jump. */
  private trackPlayer(playing: boolean): void {
    const { playhead, player, drag } = this;
    if (playhead.isCoasting || drag?.type === "scrub" || this.pinch) return;
    const { position } = player;
    // What the hand holds is at the playhead, so there is nothing to catch up with.
    if (drag?.type === "tool") {
      playhead.place(position);
      return;
    }
    const away = Math.abs(position - playhead.frame);
    if (playing && away < 4) playhead.place(position);
    else if (away >= 1) playhead.jump(position, prefersReducedMotion());
    else playhead.place(position);
  }

  /** Keeps the playhead in sight while playing, and rolls along when a scrub hits the edge. */
  private steer(seconds: number, playing: boolean): void {
    const { view, drag, pointer, playhead } = this;
    if (view.centered || view.fitted) return;
    if (drag?.type === "scrub" && pointer) {
      const over =
        pointer.x < EDGE ? pointer.x - EDGE : Math.max(0, pointer.x - (view.width - EDGE));
      if (over !== 0) {
        view.panBy(over * 14 * seconds);
        this.scrubTo(pointer.x, true, false);
      }
      return;
    }
    if (drag || !this.follow) return;
    const x = view.toX(playhead.frame);
    if (playing && x > view.width * 0.6) view.bring(playhead.frame, view.width * 0.6);
    else if (x < 0 || x > view.width) view.bring(playhead.frame, view.width * 0.35);
  }

  private pickScene(frame: number): void {
    const id = this.film && sceneUnder(this.film.scenes, frame)?.id;
    if (id === this.sceneId) return;
    this.sceneId = id;
    this.dirty = true;
  }

  private paint(): void {
    const { context, film, view, bands, palette, grip, player } = this;
    this.dirty = false;
    if (!context || !film) return;
    const started = performance.now();
    this.thumbs.begin();
    const scenery: Scenery = {
      context,
      view,
      film,
      bands,
      palette,
      range: player.getState().range,
      grip: grip && { ...grip, active: this.drag?.type === "retime", locked: this.isLocked(grip) },
      sceneId: this.sceneId,
      marked: this.marked,
      thumb: (segment: Segment, offset: number) => this.thumbs.get(film, segment, offset),
      peaks: (assetId) => player.peaks(assetId),
      offsetOf: (id) => this.tool?.offsetOf(id) ?? 0,
    };
    paint(scenery);
    this.tool?.paint(scenery);
    this.thumbs.end();
    this.costs.push(performance.now() - started);
    if (this.costs.length > 600) this.costs.shift();
    this.events.onView(this.toX);
  }

  private placePlayhead(): void {
    const { view, playhead } = this;
    const x = view.centered ? view.width / 2 : playhead.x;
    this.parts.playhead.style.transform = `translateX(${x.toFixed(2)}px)`;
    this.parts.playhead.hidden = !this.film || this.film.frames === 0;
  }

  private local(event: { clientX: number; clientY: number }): { x: number; y: number } {
    const box = this.parts.root.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  private spread(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 1;
  }

  private middle(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? (a.x + b.x) / 2 : this.view.width / 2;
  }
}
