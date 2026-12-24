import { Projector } from "./Projector";
import { Frame, useArtId } from "./parts";

/** What he is up to. The drawing says it, and the words beside him only when it matters. */
export type SpliceyMood = "coming" | "listening" | "looking" | "thinking" | "working" | "done" | "lost";

/**
 * Splicey himself. This is the studio's mark with eyes on its reels, until he has a drawing of his own: that one
 * takes the place of what is in here, and nothing else. It gets the mood as `data-mood`, how loud the director is as
 * `--level`, and where he looks as `--look-x` and `--look-y`, from -1 to 1.
 */
export function Mascot({ mood, size = 112 }: { mood: SpliceyMood; size?: number }) {
  const id = useArtId();
  return (
    <span className="splicey-self" data-mood={mood}>
      <Frame id={id} w={330} h={400} size={size}>
        <g transform="translate(132 234)">
          <Projector id={id} on={mood === "working" || mood === "done"} lid={mood === "thinking" ? 0.55 : 0.25} tilt={mood === "lost" ? 14 : -4} spin="splicey-reel" />
          <Eye x={60} y={-139} r={34} />
          <Eye x={-42} y={-162} r={49} />
        </g>
      </Frame>
    </span>
  );
}

function Eye({ x, y, r }: { x: number; y: number; r: number }) {
  return (
    <g className="splicey-eye" transform={`translate(${x} ${y})`} style={{ "--far": `${r * 0.42}px` }}>
      <g className="splicey-lids">
        <circle r={r} fill="#F6FAFF" stroke="#20262F" strokeWidth="4" />
        <g className="splicey-pupil">
          <circle r={r * 0.46} fill="#0B0E14" />
          <circle cx={-r * 0.16} cy={-r * 0.18} r={r * 0.13} fill="#fff" />
        </g>
      </g>
    </g>
  );
}
