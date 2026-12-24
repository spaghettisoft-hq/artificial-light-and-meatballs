import { Projector } from "./Projector";
import { Frame, spinAt, useArtId, type ArtProps } from "./parts";

const CELLS = 12, W = 24;
const CSS = `
.alm-feed{animation:alm-feed 1.1s linear infinite}
.alm-lit{transition:transform 240ms ease-out;transform-origin:0 0}
@keyframes alm-feed{to{transform:translateX(${W}px)}}`;

/**
 * Waiting is watching. Film runs off one reel, under the projector and onto the other.
 * `progress` is real, 0 to 1: it lights the frames that are finished and moves film between the reels.
 * Leave it out when the amount is unknown.
 */
export function ThreadingFilm({ size = 320, progress, title = "Threading film", ...rest }: ArtProps & { progress?: number }) {
  const id = useArtId();
  const known = progress !== undefined && Number.isFinite(progress), p = known ? Math.min(1, Math.max(0, progress)) : 0;
  const over = known && p >= 1;
  const film = (d: string) => (
    <g fill="none"><path d={d} stroke="#4A352A" strokeWidth="9" /><path d={d} stroke="#E2B88C" strokeWidth="6" strokeDasharray="1.6 3" /><path d={d} stroke="#2A1D17" strokeWidth="3.6" /></g>
  );
  return (
    <div role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} {...(known ? { "aria-valuenow": Math.round(p * 100) } : {})} style={{ width: size, maxWidth: "100%" }}>
      <Frame id={id} w={320} h={232} size="100%" {...rest} className={`${over ? "alm-still " : ""}${rest.className ?? ""}`}>
        <style>{CSS}</style>
        <clipPath id={`${id}gate`}><rect x="16" y="186" width={CELLS * W} height="38" rx="5" /></clipPath>
        {film("M106 46C52 44 18 86 18 146V206")}
        {film("M176 58C246 50 302 92 302 146V206")}
        <g transform="translate(138 126) scale(.52)">
          <Projector id={id} spin="alm-spin-fast" spinStyle={spinAt(known ? 2.4 : 1.8)} packs={[1 - 0.75 * p, 0.25 + 0.75 * p]} lid={over ? 0.55 : 0.28} gaze={[0.1, 0.4]} tilt={6} />
        </g>
        <g clipPath={`url(#${id}gate)`}>
          <rect x="16" y="186" width={CELLS * W} height="38" fill="#17110F" />
          <rect x="16" y="193" width={CELLS * W} height="24" fill="#33405A" />
          <g transform="translate(16 193)"><rect className="alm-lit" width={CELLS * W} height="24" fill="#8AD5FF" style={{ transform: `scaleX(${p})` }} /></g>
          <g className="alm-feed">
            {Array.from({ length: CELLS + 1 }, (_, i) => {
              const x = 16 + (i - 1) * W;
              return (
                <g key={i}>
                  <path d={`M${x} 186V224`} stroke="#17110F" strokeWidth="4" />
                  <path d={`M${x + 5} 189.5h4M${x + 15} 189.5h4M${x + 5} 220.5h4M${x + 15} 220.5h4`} stroke="#EADBC8" strokeWidth="3" />
                </g>
              );
            })}
          </g>
        </g>
      </Frame>
    </div>
  );
}
