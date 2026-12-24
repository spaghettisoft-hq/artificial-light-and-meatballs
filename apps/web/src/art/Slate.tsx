import { useEffect, useRef } from "react";
import { Frame, useArtId, type ArtProps } from "./parts";

const CSS = `
.alm-clap{transform-origin:14px 54px;animation:alm-clap 340ms both}
.alm-jolt{animation:alm-jolt 340ms both}
@keyframes alm-clap{0%{transform:rotate(-26deg);animation-timing-function:cubic-bezier(.7,0,1,.6)}38%{transform:rotate(0)}56%{transform:rotate(-3.5deg)}72%,100%{transform:rotate(0)}}
@keyframes alm-jolt{0%,38%{transform:none}48%{transform:translateY(2.5px)}100%{transform:none}}`;

export interface SlateProps extends ArtProps {
  production?: string;
  scene?: string | number;
  take?: string | number;
  roll?: string | number;
  /** Show it already closed, with no snap. */
  still?: boolean;
  onDone?: () => void;
}
/** The clapper. Snaps once when it mounts. Give it a new `key` to snap again. */
export function Slate({ size = 220, production = "", scene = "", take = "", roll = "", still = false, onDone, ...rest }: SlateProps) {
  const id = useArtId(), done = useRef(onDone);
  useEffect(() => { done.current = onDone; }, [onDone]);
  useEffect(() => {
    if (still) return;
    const t = setTimeout(() => done.current?.(), 340);
    return () => clearTimeout(t);
  }, [still]);
  const stripes = (y: number, lean: number) => (
    <g>
      <rect x="8" y={y} width="224" height="24" rx="3" fill="#EAF4FF" />
      <g clipPath={`url(#${id}s${y})`} fill="#1560B8">{[0, 1, 2, 3, 4, 5].map((i) => <path key={i} d={`M${10 + i * 44} ${y}h22l${lean} 24h-22Z`} />)}</g>
      <clipPath id={`${id}s${y}`}><rect x="8" y={y} width="224" height="24" rx="3" /></clipPath>
    </g>
  );
  const text = (label: string, value: string | number, x: number, y: number, big: number, max: number) => {
    const long = String(value).length * big * 0.4 > max;
    return (
      <g>
        <text x={x} y={y} fontSize="8.5" fill="#A9BBD9" fontFamily="'Mona Sans Variable','Mona Sans',system-ui,sans-serif">{label}</text>
        <text x={x} y={y + big * 0.86} fontSize={big} fill="#EAF4FF" fontFamily="'Bebas Neue','Arial Narrow',sans-serif" letterSpacing=".4" {...(long ? { textLength: max, lengthAdjust: "spacingAndGlyphs" as const } : {})}>{value}</text>
      </g>
    );
  };
  return (
    <Frame id={id} w={240} h={196} size={size} {...rest} className={`${still ? "alm-still " : ""}${rest.className ?? ""}`}>
      <style>{CSS}</style>
      <g className="alm-jolt">
        <rect x="8" y="52" width="224" height="138" rx="7" fill="#0E1730" stroke="#33405A" strokeWidth="1.5" />
        {stripes(54, -14)}
        <path d="M20 134H220M92 142V182M158 142V182" stroke="#33405A" strokeWidth="1.5" />
        {text("Production", production, 20, 94, 30, 200)}
        {text("Scene", scene, 20, 148, 32, 66)}
        {text("Take", take, 100, 148, 32, 52)}
        {text("Roll", roll, 166, 148, 32, 54)}
      </g>
      <g className="alm-clap">{stripes(28, 14)}</g>
      <g className="alm-jolt"><path d="M6 30H28V74H6Z" fill={`url(#${id}plate)`} stroke="#20262F" strokeWidth="1.5" /><circle cx="17" cy="42" r="2.6" fill="#39414C" /><circle cx="17" cy="62" r="2.6" fill="#39414C" /></g>
    </Frame>
  );
}
