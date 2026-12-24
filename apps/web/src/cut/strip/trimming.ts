import { type StripGrip, type StripPoint, type StripSurface, Snapper } from "../../player";
import { linesOf } from "../edit/lines";
import { type Side, trimRange, trimToLength } from "../edit/moves";
import { type Edit, shotAt, shotsOf } from "../edit/shots";
import type { Bench, Making } from "./bench";

type Shot = ReturnType<typeof shotsOf>[number];
export type Edge = { shot: Shot; index: number; side: Side };

const REACH = 6;
/** A thumb gets the edges of the shot on screen, and room to miss. */
const TOUCH_REACH = 26;

/** The edge of a shot under a pointer. */
export function edgeAt(edit: Edit, { x, y, touch }: StripPoint, { view, bands }: StripSurface, frame: number): Edge | undefined {
  if (y < bands.names || y >= bands.names + bands.pictures) return undefined;
  const shots = shotsOf(edit);
  if (touch) {
    const shot = shotAt(edit, frame);
    if (!shot) return undefined;
    const index = shots.findIndex(({ section }) => section.id === shot.section.id);
    const [left, right] = [view.toX(shot.was.at), view.toX(shot.was.at + shot.was.frames)];
    const isWide = right - left > TOUCH_REACH * 3;
    if (Math.abs(x - right) < TOUCH_REACH) return { shot, index, side: "tail" };
    return isWide && Math.abs(x - left) < TOUCH_REACH ? { shot, index, side: "head" } : undefined;
  }
  const at = view.toFrame(x);
  const index = shots.findIndex(({ was }) => at < was.at + was.frames);
  const last = shots.length - 1;
  const shot = shots[index < 0 ? last : index];
  if (!shot || at < -REACH / view.scale) return undefined;
  const [left, right] = [view.toX(shot.was.at), view.toX(shot.was.at + shot.was.frames)];
  if (Math.abs(right - x) <= REACH) return { shot, index: index < 0 ? last : index, side: "tail" };
  return x - left <= REACH && right - left > REACH * 3 ? { shot, index, side: "head" } : undefined;
}

type TrimHooks = {
  onStart: (edge: Edge) => void;
  /** Frames to draw everything out of place, so the edge stays under the hand. */
  onShift: (frames: number) => void;
  onDone: (edge: Edge, loss: number) => void;
};

/** Drags one edge. The film gets shorter or longer under the hand, and the stage shows the frame at the edge. */
export function trimGrip(edge: Edge, bench: Bench, surface: StripSurface, hooks: TrimHooks): StripGrip {
  const { shot, side } = edge;
  const { id } = shot.section;
  const start = bench.edit;
  const { fps, player } = bench;
  const snapper = new Snapper();
  const [gain, most] = start ? trimRange(start, id, side, fps, bench.assetOf) : [0, 0];
  const marks = start ? marksFor(start, edge, fps, player.frame) : [];
  let loss = 0;
  const make: Making = (edit) => trimToLength(edit, id, side, shot.was.frames - loss);

  const show = () => {
    const { at, frames } = shot.was;
    const cutAt = side === "tail" ? at + frames - loss : at;
    player.seek(side === "tail" ? cutAt - 1 : cutAt);
    surface.say({ text: `${((frames - loss) / fps).toFixed(2)}s`, x: surface.view.toX(cutAt), snapped: loss !== 0 && snapper.held !== undefined });
  };
  return {
    isFine: true,
    begin() {
      hooks.onStart(edge);
      show();
    },
    move({ frames, free, scale }) {
      if (!start) return;
      const wanted = Math.min(most, Math.max(gain, side === "tail" ? -frames : frames));
      const snapped = Math.round(free ? wanted : snapper.snap(wanted, marks, scale));
      const now = Math.min(most, Math.max(gain, snapped));
      if (now !== loss) {
        loss = now;
        bench.preview(make, start);
        if (side === "head") hooks.onShift(loss);
        if (snapper.held !== undefined) navigator.vibrate?.(4);
      }
      show();
    },
    end(finished) {
      surface.say(undefined);
      hooks.onDone(edge, loss);
      if (!finished || loss === 0) {
        bench.preview(null);
        return;
      }
      const { at, frames } = shot.was;
      bench.commit("Trim a shot", make, side === "tail" ? at + frames - loss : at);
    },
  };
}

/** Where an edge wants to stop: where it was, at the end or the start of a line, at the playhead, and at whole quarters of a second. */
function marksFor(edit: Edit, { shot, side }: Edge, fps: number, playhead: number): number[] {
  const { at, frames } = shot.was;
  const end = at + frames;
  const loseTo = (frame: number) => (side === "tail" ? end - frame : frame - at);
  const lines = linesOf(edit).filter((line) => line.at < end && line.at + line.frames > at);
  const quarters = Array.from({ length: 8 }, (_, step) => frames - Math.round(((step + 1) * fps) / 4));
  return [0, ...lines.flatMap((line) => [loseTo(line.at), loseTo(line.at + line.frames)]), loseTo(playhead + (side === "tail" ? 1 : 0)), ...quarters];
}
