import { duckLevel, type Scenery, type StripGrip, type StripPoint, type StripSurface } from "../../player";
import { moveStop } from "../edit/mix";
import { type Edit, lengthOf } from "../edit/shots";
import type { Bench, Making } from "./bench";

const REACH = 7;
const TOUCH_REACH = 22;
const BAR = 2;
const BAR_STEP = 3;

type StopEdge = { index: number; side: "start" | "end"; x: number };

const topOf = ({ names, pictures, seam }: StripSurface["bands"]): number => names + pictures + seam;

/** The edge of a silence under a pointer. */
export function stopEdgeAt(edit: Edit, { x, y, touch }: StripPoint, { view, bands }: StripSurface): StopEdge | undefined {
  if (y < topOf(bands)) return undefined;
  const reach = touch ? TOUCH_REACH : REACH;
  const edges = (edit.mix.stops ?? []).flatMap(({ at, frames }, index): StopEdge[] => [
    { index, side: "start", x: view.toX(at) },
    { index, side: "end", x: view.toX(at + frames) },
  ]);
  return edges.filter((edge) => Math.abs(edge.x - x) <= reach).sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
}

/** Drags where the music stops, or where it comes back. */
export function stopGrip({ index, side }: StopEdge, bench: Bench, surface: StripSurface): StripGrip | undefined {
  const start = bench.edit;
  const stops = start?.mix.stops ?? [];
  const stop = stops[index];
  if (!start || !stop) return undefined;
  let moved = stop;
  const make: Making = (edit) => moveStop(edit, stop, moved);
  let edge = side === "start" ? stop.at : stop.at + stop.frames;
  const show = () => {
    bench.player.seek(edge);
    surface.say({ text: side === "start" ? "Music stops" : "Music is back", x: surface.view.toX(edge) });
  };
  return {
    isFine: true,
    begin: show,
    move({ frames }) {
      const end = stop.at + stop.frames;
      edge = Math.round(side === "start" ? Math.min(end - 2, Math.max(0, stop.at + frames)) : Math.max(stop.at + 2, Math.min(lengthOf(start), end + frames)));
      moved = side === "start" ? { at: edge, frames: end - edge } : { at: stop.at, frames: edge - stop.at };
      bench.preview(make, start);
      show();
    },
    end(finished) {
      surface.say(undefined);
      if (finished && moved !== stop) bench.commit("Move where the music stops", make, edge);
      else bench.preview(null);
    },
  };
}

/** The music as it will be heard: lower under speech, and gone where it stops. */
export function paintMusic({ context, view, film, bands, palette, peaks }: Scenery, scoreId: string | null): void {
  const score = film.scores.find(({ id }) => id === scoreId);
  const wave = score && peaks(score.assetId);
  const top = topOf(bands);
  const middle = top + bands.sound / 2;
  if (wave) {
    const perFrame = wave.perSecond / film.fps;
    context.fillStyle = palette.ink;
    context.globalAlpha = 0.3;
    context.beginPath();
    const last = Math.min(view.width, view.toX(film.frames));
    // On a grid fixed to the film, so nothing shimmers while it scrolls.
    const origin = view.toX(0);
    for (let step = Math.max(0, Math.floor(-origin / BAR_STEP)); origin + step * BAR_STEP < last; step++) {
      const frame = (step * BAR_STEP) / view.scale;
      const level = duckLevel(film, Math.floor(frame));
      const loud = (wave.values[Math.floor(frame * perFrame)] ?? 0) / 255;
      const size = Math.sqrt(loud) * level * (bands.sound / 2 - 1);
      if (size > 0.4) context.rect(origin + step * BAR_STEP, middle - size, BAR, size * 2);
    }
    context.fill();
    context.globalAlpha = 1;
  }
  for (const { at, frames } of film.stops ?? []) {
    const left = view.toX(at);
    const right = view.toX(at + frames);
    context.fillStyle = palette.accentSoft;
    context.fillRect(left, top, right - left, bands.sound);
    context.fillStyle = palette.accent;
    for (const x of [left, right]) {
      context.beginPath();
      context.roundRect(x - 1.5, top, 3, bands.sound, 1.5);
      context.fill();
    }
  }
}
