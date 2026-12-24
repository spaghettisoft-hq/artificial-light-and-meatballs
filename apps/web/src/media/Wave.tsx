import "./wave.css";
import { useMemo } from "react";
import { useBars } from "./peaks";
import { usePlaying } from "./sound";

type WaveProps = { id: string; peaks: string | undefined };

/** The shape of a sound. What has been heard is bright. Before it is measured, it is a quiet line. */
export function Wave({ id, peaks }: WaveProps) {
  const bars = useBars(peaks);
  const playing = usePlaying(id);
  const heard = playing && playing.length > 0 ? playing.seconds / playing.length : 0;
  const shape = useMemo(() => (bars ? outline(bars) : null), [bars]);
  if (!shape) return <span className="wave" data-flat="" />;
  return (
    <svg className="wave" viewBox={`0 0 ${bars?.length ?? 1} 100`} preserveAspectRatio="none" aria-hidden="true">
      <path d={shape} className="wave-rest" />
      <path d={shape} className="wave-heard" style={{ clipPath: `inset(0 ${(1 - heard) * 100}% 0 0)` }} />
    </svg>
  );
}

/** One bar for each value, drawn as a single path so a wall of them stays cheap. */
function outline(bars: readonly number[]): string {
  return bars
    .map((value, x) => {
      const half = Math.max(0.8, value * 48);
      return `M${x + 0.18} ${(50 - half).toFixed(1)}h.64v${(half * 2).toFixed(1)}h-.64z`;
    })
    .join("");
}
