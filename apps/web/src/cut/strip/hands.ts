import type { Scenery, StripGrip, StripPoint, StripSurface, StripTool } from "../../player";
import { prefersReducedMotion } from "../../motion";
import { stripLesson } from "../shot/first-time";
import { type Edit, shotAt, shotsOf } from "../edit/shots";
import type { Drop } from "../../media";
import type { Bench } from "./bench";
import { listenForDrops } from "./dropping";
import { liftGrip } from "./lifting";
import { Spring } from "./spring";
import { paintMusic, stopEdgeAt, stopGrip } from "./stopping";
import { type Edge, edgeAt, trimGrip } from "./trimming";

/** How far the neighbors are knocked when an edge is let go, in pixels. */
const KNOCK = 7;

/** The director's hands on the strip in the cutting room: drag an edge, or pick a shot up and put it somewhere else. */
export class Hands implements StripTool {
  private isListening = false;
  private surface: StripSurface | undefined;
  private readonly moving = new Map<string, Spring>();
  private shift: Spring | undefined;
  private liftedId: string | undefined;
  private held: Edge | undefined;
  /** Where something from the library would land, as a place among the shots. */
  private slot: number | undefined;
  private last = 0;

  constructor(
    private readonly bench: Bench,
    /** Something from outside landed between two shots. */
    private readonly onDrop: (drop: Drop, place: number) => void,
  ) {}

  attach = (surface: StripSurface): (() => void) => {
    this.surface = surface;
    const stopDrops = listenForDrops(surface.root, { aim: (x) => this.aim(x), drop: this.onDrop });
    return () => {
      stopDrops();
      this.surface = undefined;
      surface.view.shift = 0;
    };
  };

  /** While he listens, the music is on the strip, and where it stops can be dragged. */
  listen(on: boolean): void {
    this.isListening = on;
    this.surface?.invalidate();
  }

  at(point: StripPoint): StripGrip | undefined {
    const { surface, bench } = this;
    const { edit, player } = bench;
    if (!surface || !edit) return undefined;
    if (this.isListening) {
      const stop = stopEdgeAt(edit, point, surface);
      if (stop) return stopGrip(stop, bench, surface);
    }
    const edge = edgeAt(edit, point, surface, player.frame);
    return edge && trimGrip(edge, bench, surface, { onStart: this.take, onShift: this.push, onDone: this.release });
  }

  lift(point: StripPoint): StripGrip | undefined {
    const { surface, bench } = this;
    if (!surface || !bench.edit) return undefined;
    const id = shotAt(bench.edit, surface.view.toFrame(point.x))?.section.id;
    if (!id) return undefined;
    return liftGrip(id, point, bench, surface, {
      onStart: () => {
        this.liftedId = id;
      },
      onOrder: (before, after) => {
        stripLesson.learned();
        this.makeRoom(before, after);
      },
      onDone: () => {
        this.liftedId = undefined;
        surface.invalidate();
      },
    });
  }

  offsetOf(segmentId: string): number {
    // A clip that ran out is drawn in two parts, and they move together.
    return this.moving.get(segmentId.replace(/\/hold$/u, ""))?.value ?? 0;
  }

  /** Shows where a drop would land. Returns the place among the shots. */
  private aim(clientX: number | null): number {
    const { surface, bench } = this;
    const { edit } = bench;
    const shots = edit ? shotsOf(edit) : [];
    if (!surface || clientX === null) {
      this.slot = undefined;
      surface?.invalidate();
      return shots.length;
    }
    const frame = surface.view.toFrame(clientX - surface.root.getBoundingClientRect().left);
    const next = shots.findIndex(({ was }) => frame < was.at + was.frames / 2);
    this.slot = next < 0 ? shots.length : next;
    surface.invalidate();
    return this.slot;
  }

  paint(scenery: Scenery): void {
    this.tick();
    const { edit, player } = this.bench;
    if (!edit) return;
    if (this.isListening) paintMusic(scenery, player.getState().scoreId);
    const shots = shotsOf(edit);
    for (const { section, was } of shots) if (section.id === this.liftedId) paintSlot(scenery, was.at, was.frames);
    const isStill = player.getState().status !== "playing";
    const current = shotAt(edit, player.frame);
    if (isStill && current && !this.liftedId && !this.isListening) {
      paintFrame(scenery, current.was.at, current.was.frames, this.offsetOf(current.section.id), this.surface?.isTouch ?? false, this.held?.side);
    }
    if (this.slot !== undefined) paintSeam(scenery, shots[this.slot]?.was.at ?? scenery.film.frames);
  }

  private readonly take = (edge: Edge): void => {
    this.held = edge;
  };

  private readonly push = (frames: number): void => {
    if (this.surface) this.surface.view.shift = frames;
  };

  /** The neighbors take the knock, and the film slides back into its place. */
  private readonly release = ({ index, side }: Edge, loss: number): void => {
    if (loss !== 0) stripLesson.learned();
    this.held = undefined;
    const { surface, bench } = this;
    if (!surface || prefersReducedMotion() || loss === 0) {
      if (surface) surface.view.shift = 0;
      return;
    }
    if (side === "head") this.shift = new Spring(surface.view.shift);
    const after = side === "tail" ? (bench.edit?.sections.slice(index + 1) ?? []) : (bench.edit?.sections.slice(0, index) ?? []);
    const push = Math.sign(loss) * (side === "tail" ? 1 : -1) * KNOCK;
    after.forEach(({ id }, away) => away < 6 && this.moving.set(id, new Spring(push / (away + 1))));
    surface.invalidate();
  };

  /** Every shot that changed places is drawn where it was, and springs to where it is. */
  private makeRoom(before: Edit, after: Edit): void {
    const { surface } = this;
    if (!surface || prefersReducedMotion()) return;
    const old = new Map(shotsOf(before).map(({ section, was }) => [section.id, was.at]));
    for (const { section, was } of shotsOf(after)) {
      const from = old.get(section.id);
      if (from === undefined || from === was.at) continue;
      this.moving.set(section.id, new Spring((from - was.at) * surface.view.scale + this.offsetOf(section.id)));
    }
    surface.invalidate();
  }

  private tick(): void {
    const now = performance.now();
    const seconds = Math.min(0.04, (now - this.last) / 1000);
    this.last = now;
    const { surface, shift } = this;
    if (!surface) return;
    for (const [id, spring] of this.moving) if (!spring.tick(seconds)) this.moving.delete(id);
    if (shift) {
      if (!shift.tick(seconds)) this.shift = undefined;
      surface.view.shift = shift.value;
    }
    if (this.moving.size > 0 || this.shift) queueMicrotask(surface.invalidate);
  }
}

/** The shot on screen. Its two ends show that they can be taken hold of. */
function paintFrame({ context, view, bands, palette }: Scenery, at: number, frames: number, away: number, isTouch: boolean, held: Edge["side"] | undefined): void {
  const left = view.toX(at) + away;
  const width = Math.max(4, frames * view.scale - 1);
  const top = bands.names;
  context.strokeStyle = palette.ink;
  context.lineWidth = 2;
  context.beginPath();
  context.roundRect(left + 1, top + 1, width - 2, bands.pictures - 2, 4);
  context.stroke();
  const grip = isTouch ? 9 : 5;
  if (width < grip * 4) return;
  for (const side of ["head", "tail"] as const) {
    const x = side === "head" ? left : left + width - grip;
    context.fillStyle = held === side ? palette.accent : palette.ink;
    context.beginPath();
    context.roundRect(x, top, grip, bands.pictures, side === "head" ? [4, 0, 0, 4] : [0, 4, 4, 0]);
    context.fill();
    context.fillStyle = palette.canvas;
    context.fillRect(x + grip / 2 - 0.75, top + bands.pictures / 2 - 7, 1.5, 14);
  }
}

/** The hole a lifted shot would drop into. */
function paintSlot({ context, view, bands, palette }: Scenery, at: number, frames: number): void {
  const left = view.toX(at);
  context.fillStyle = palette.canvas;
  context.fillRect(left, bands.names, frames * view.scale, bands.pictures);
  context.fillStyle = palette.accentSoft;
  context.beginPath();
  context.roundRect(left + 1, bands.names + 1, Math.max(2, frames * view.scale - 3), bands.pictures - 2, 4);
  context.fill();
}

function paintSeam({ context, view, bands, palette }: Scenery, at: number): void {
  context.fillStyle = palette.accent;
  context.beginPath();
  context.roundRect(view.toX(at) - 2, bands.names - 4, 4, bands.pictures + 8, 2);
  context.fill();
}
