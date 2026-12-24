import { type PointerEvent, useRef, useState } from "react";
import { fullOf } from "../media";
import { type ProjectFilm, usePlayerState } from "../player";
import type { Box, EntityOf } from "../protocol";
import { useStore } from "../store";
import { CORNERS, type Corner, FIRST_MOVE, moved, resized } from "./boxes";

type Which = "from" | "to";
type Drag = { which: Which; corner: Corner | undefined; x: number; y: number; start: Box };

type FramingProps = { film: ProjectFilm; beat: EntityOf<"beat">; still: EntityOf<"asset"> };

/**
 * The whole still, with where the camera starts and where it ends drawn on it. It steps aside while the film
 * plays, so letting go and pressing Space shows the move at once.
 */
export function Framing({ film, beat, still }: FramingProps) {
  const store = useStore();
  const { status } = usePlayerState(film.player);
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag>(undefined);
  const [draft, setDraft] = useState<{ from: Box; to: Box }>();
  const move = draft ?? beat.data.move ?? FIRST_MOVE;
  const isDrawn = draft !== undefined || beat.data.move !== undefined;
  if (status === "playing") return null;

  const save = (next: { from: Box; to: Box }) => store.change("Move the camera", (tx) => tx.patch("beat", beat.id, { move: next }));
  const start = (which: Which, corner?: Corner) => (event: PointerEvent<HTMLElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { which, corner, x: event.clientX, y: event.clientY, start: move[which] };
  };
  const pull = (event: PointerEvent<HTMLElement>) => {
    const frame = root.current?.getBoundingClientRect();
    const now = drag.current;
    if (!now || !frame) return;
    const [dx, dy] = [(event.clientX - now.x) / frame.width, (event.clientY - now.y) / frame.height];
    const box = now.corner ? resized(now.start, now.corner, dx, dy) : moved(now.start, dx, dy);
    setDraft({ from: move.from, to: move.to, [now.which]: box });
  };
  const drop = () => {
    drag.current = undefined;
    if (draft) save(draft);
    setDraft(undefined);
  };
  const nudge = (which: Which) => (event: React.KeyboardEvent) => {
    const step = event.shiftKey ? 0.05 : 0.01;
    const box = move[which];
    const next = {
      ArrowLeft: () => moved(box, -step, 0),
      ArrowRight: () => moved(box, step, 0),
      ArrowUp: () => moved(box, 0, -step),
      ArrowDown: () => moved(box, 0, step),
      "+": () => resized(box, "se", step, step),
      "-": () => resized(box, "se", -step, -step),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    save({ from: move.from, to: move.to, [which]: next() });
  };

  const src = fullOf(still.data);
  return (
    <div className="framing" ref={root} data-drawn={isDrawn ? "" : undefined} onClick={(event) => event.stopPropagation()}>
      {src && <img src={src} alt="" draggable={false} />}
      {(["from", "to"] as const).map((which) => (
        <div
          key={which}
          className="framing-box"
          data-which={which}
          role="group"
          tabIndex={0}
          aria-label={which === "from" ? "Where the camera starts. Arrow keys move it, plus and minus size it." : "Where the camera ends. Arrow keys move it, plus and minus size it."}
          style={place(move[which])}
          onPointerDown={start(which)}
          onPointerMove={pull}
          onPointerUp={drop}
          onPointerCancel={drop}
          onKeyDown={nudge(which)}
        >
          <span className="framing-name">{which === "from" ? "Start" : "End"}</span>
          {CORNERS.map((corner) => (
            <i key={corner} data-corner={corner} onPointerDown={start(which, corner)} />
          ))}
        </div>
      ))}
    </div>
  );
}

const percent = (value: number): string => `${(value * 100).toFixed(2)}%`;
const place = ({ x, y, w, h }: Box) => ({ left: percent(x), top: percent(y), width: percent(w), height: percent(h) });
