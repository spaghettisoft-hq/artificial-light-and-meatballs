// The projector character, built from reusable vector parts. No blur or lighting filters, so it is cheap to animate.
import { useId, type CSSProperties, type ReactNode } from "react";
import "./art.css";

export interface ArtProps {
  /** Width in pixels, or any CSS length. Height follows. */
  size?: number | string;
  className?: string;
  /** Read aloud when set. Without it the art is decorative and hidden from screen readers. */
  title?: string;
}

const BALL =
  "M100.3 0C100.3 8.6 98.5 17.4 96.4 25.8C94.2 34.2 91.8 43.1 87.3 50.4C82.8 57.7 75.7 63.4 69.5 69.5C63.4 75.7 57.6 82.7 50.3 87.2C43 91.6 34.2 94.1 25.9 96.5C17.5 98.9 8.6 101.7 0 101.4C-8.6 101.1-17.1 97.5-25.4 95C-33.8 92.4-42.5 90.5-49.8 86.3C-57.2 82.1-63.5 75.7-69.7 69.7C-76 63.8-82.8 57.8-87.5 50.5C-92.2 43.3-96 34.7-98 26.3C-100.1 17.8-100 8.7-99.9 0C-99.7-8.7-99.4-17.8-97-26C-94.7-34.2-89.9-41.8-85.6-49.4C-81.4-57.1-77.7-65.7-71.7-71.7C-65.7-77.8-57.2-81.6-49.5-85.8C-41.9-90.1-34.3-95.1-26-97.2C-17.8-99.2-8.7-98.3 0-98.2C8.7-98.2 17.6-98.9 26-97.1C34.4-95.3 43-91.8 50.5-87.5C58.1-83.3 65.5-77.7 71.5-71.5C77.5-65.2 82.4-57.6 86.5-50C90.6-42.3 93.7-34 96-25.7C98.3-17.4 100.2-8.6 100.3 0Z";
const CRUMB = "M9.4 0C9.6 2.9 9.2 7.6 7.3 9.1C5.3 10.6.7 9.6-2 8.9C-4.8 8.1-8.3 6.7-9.4 4.5C-10.4 2.3-9.7-1.7-8.5-4.1C-7.4-6.6-4.8-9.6-2.3-10.2C.2-10.9 4.4-9.7 6.4-8C8.4-6.3 9.3-2.9 9.4 0Z";
/** x, y, scale, turn: crumbs of ground meat, flatter toward the edge of the ball. */
const CRUMBS: ReadonlyArray<readonly [number, number, number, number]> = [
  [-52, -58, 1.5, 20], [-20, -74, 1.4, 70], [22, -72, 1.6, 10], [58, -52, 1.4, 40], [-78, -22, 1.4, 90], [-46, -22, 1.6, 0], [30, -44, 1.3, 120], [48, -14, 1.7, 30], [80, -8, 1.2, 80],
  [-70, 14, 1.6, 50], [-36, 12, 1.5, 100], [4, 14, 1.8, 15], [40, 22, 1.4, 60], [-54, 38, 1.5, 140], [-16, 40, 1.3, 30], [18, 42, 1.5, 85], [70, 28, 1.3, 20], [-44, 72, 1.4, 10], [-6, 82, 1.6, 45], [34, 76, 1.5, 100], [62, 58, 1.2, 0], [-72, 52, 1.1, 60], [2, -44, 1.1, 10],
];

export const useArtId = () => `alm${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
export const ref = (id: string, name: string) => `url(#${id}${name})`;
export const spinAt = (seconds: number, reverse = false): CSSProperties => ({ animationDuration: `${seconds}s`, animationDirection: reverse ? "reverse" : "normal" });

export function Frame({ id, w, h, size = w, className, title, children }: ArtProps & { id: string; w: number; h: number; children: ReactNode }) {
  const label = title ? { role: "img", "aria-label": title } : { "aria-hidden": true };
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox={`0 0 ${w} ${h}`} width={size} className={`alm-art${className ? ` ${className}` : ""}`} {...label}>
      <ArtDefs id={id} />
      {children}
    </svg>
  );
}

const grad = (stops: ReadonlyArray<readonly [number, string, number?]>) => stops.map(([o, c, a]) => <stop key={o} offset={o} stopColor={c} stopOpacity={a ?? 1} />);

function ArtDefs({ id }: { id: string }) {
  return (
    <defs>
      <radialGradient id={`${id}meat`} gradientUnits="userSpaceOnUse" cx="-34" cy="-40" r="160">{grad([[0, "#E59A62"], [0.22, "#C8733C"], [0.5, "#9A4A24"], [0.78, "#5E2612"], [1, "#2A0E06"]])}</radialGradient>
      <radialGradient id={`${id}shade`} gradientUnits="userSpaceOnUse" cx="-30" cy="-36" r="138">{grad([[0.5, "#120402", 0], [0.8, "#120402", 0.45], [1, "#0A0204", 0.9]])}</radialGradient>
      <linearGradient id={`${id}steel`} x2="0" y2="1">{grad([[0, "#1B2029"], [0.07, "#79838F"], [0.18, "#F6FAFF"], [0.28, "#AEB8C4"], [0.45, "#4C5561"], [0.57, "#20262F"], [0.72, "#5C6570"], [0.86, "#A58D78"], [1, "#12151B"]])}</linearGradient>
      <linearGradient id={`${id}gun`} x2="0" y2="1">{grad([[0, "#0B0E13"], [0.18, "#9AA5B1"], [0.32, "#4A525D"], [0.56, "#14181F"], [0.8, "#3F4650"], [1, "#07090D"]])}</linearGradient>
      <linearGradient id={`${id}plate`} x2="1" y2="1">{grad([[0, "#F4F9FF"], [0.3, "#98A3AF"], [0.52, "#C9D2DC"], [0.72, "#6C7783"], [1, "#39414C"]])}</linearGradient>
      <linearGradient id={`${id}deck`}>{grad([[0, "#1C222B"], [0.15, "#8D98A5"], [0.32, "#F4F9FF"], [0.46, "#8E99A6"], [0.7, "#39414C"], [0.86, "#7D6E62"], [1, "#1A1D24"]])}</linearGradient>
      <radialGradient id={`${id}glass`} cx=".45" r=".56">{grad([[0, "#FFFFFF"], [0.3, "#F2FBFF"], [0.5, "#A9E1FF"], [0.72, "#4FB8FF"], [1, "#0F4793"]])}</radialGradient>
      <radialGradient id={`${id}dead`} cx=".4" cy=".35" r=".7">{grad([[0, "#3B5C8C"], [0.6, "#13264A"], [1, "#060B18"]])}</radialGradient>
      <radialGradient id={`${id}red`} cx=".6" cy=".55" r=".6">{grad([[0, "#FF6A4D"], [0.35, "#E5231C"], [0.7, "#98100F"], [1, "#3A0406"]])}</radialGradient>
      <radialGradient id={`${id}bloom`}>{grad([[0, "#CDEEFF", 0.75], [0.3, "#6FC6FF", 0.32], [0.65, "#3E93E6", 0.08], [1, "#2A6CC4", 0]])}</radialGradient>
      <linearGradient id={`${id}beam`}>{grad([[0, "#EAF8FF", 0.95], [0.12, "#A4DDFF", 0.7], [0.4, "#58B6FB", 0.4], [0.75, "#3E93E6", 0.17], [1, "#2A6CC4", 0]])}</linearGradient>
    </defs>
  );
}

/** A strand of spaghetti: outline, body, two highlights. */
export function Noodle({ d, w = 13 }: { d: string; w?: number }) {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} stroke="#6B3E08" strokeWidth={w} />
      <path d={d} stroke="#D0902A" strokeWidth={w * 0.84} />
      <path d={d} stroke="#F4C552" strokeWidth={w * 0.58} transform={`translate(${-w * 0.07} ${-w * 0.07})`} />
      <path d={d} stroke="#FFF1C2" strokeWidth={w * 0.16} transform={`translate(${-w * 0.16} ${-w * 0.16})`} />
    </g>
  );
}

/** Ball of radius 100 around 0,0. */
export function Meatball({ id, belt = true, herbs = true }: { id: string; belt?: boolean; herbs?: boolean }) {
  return (
    <g>
      <path d={BALL} fill={ref(id, "meat")} />
      {CRUMBS.map(([x, y, s, t]) => (
        <g key={`${x}.${y}`} transform={`translate(${x} ${y})`}>
          <path d={CRUMB} transform={`translate(2.4 3.4) rotate(${t}) scale(${s})`} fill="#3E1507" opacity=".42" />
          <path d={CRUMB} transform={`rotate(${t}) scale(${s * 0.9})`} fill={x + y < 10 ? "#D98A52" : "#9A4C27"} opacity=".5" />
          <path d={CRUMB} transform={`translate(-3 -4) rotate(${t}) scale(${s * 0.4})`} fill="#FFD1A0" opacity={x + y < -20 ? 0.4 : 0.12} />
        </g>
      ))}
      {herbs && (
        <>
          <g fill="#6FA53C">{["-68 -34 60", "-34 36 -30", "34 -62 20", "-50 66 10", "20 60 70"].map((t) => { const [x, y, r] = t.split(" "); return <path key={t} d="M-8 0C-4-6 4-6 8 0C4 6-4 6-8 0Z" transform={`translate(${x} ${y}) rotate(${r})`} />; })}</g>
          <g fill="#FBEFD4">{["-38 -52 10", "-62 4 40", "8 72 -20", "50 -34 -30"].map((t) => { const [x, y, r] = t.split(" "); return <path key={t} d="M-6-2L1-5L6 0L4 4L-4 4Z" transform={`translate(${x} ${y}) rotate(${r})`} />; })}</g>
        </>
      )}
      {belt && (
        <>
          <path d="M-96 31A96 16 0 0 0 96 31L91 44A91 16 0 0 1-91 44Z" fill={ref(id, "deck")} />
          <g fill="#F2C777" stroke="#4E2B0A" strokeWidth=".8">{[-84, -62, -34, 0, 34, 62, 84].map((x) => <circle key={x} cx={x} cy={37.5 + 15.5 * Math.sqrt(1 - (x / 96) ** 2)} r="2.4" />)}</g>
        </>
      )}
      <path d={BALL} fill={ref(id, "shade")} />
    </g>
  );
}

const HOLES = [0, 1, 2, 3, 4].map((i) => { const t = (i * 72 - 90) * (Math.PI / 180); return [57 * Math.cos(t), 57 * Math.sin(t)] as const; });
const PLATE = `M-100 0a100 100 0 1 0 200 0a100 100 0 1 0-200 0Z${HOLES.map(([x, y]) => `M${(x - 23.5).toFixed(1)} ${y.toFixed(1)}a23.5 23.5 0 1 0 47 0a23.5 23.5 0 1 0-47 0Z`).join("")}`;

/** Film reel. `pack` is how full it is, 0 to 1. The plate turns, the light on it does not. */
export function Reel({ id, x, y, r, pack = 0.8, spin = "", style, depth = 0.18 }: { id: string; x: number; y: number; r: number; pack?: number; spin?: string; style?: CSSProperties | undefined; depth?: number }) {
  const k = r / 100;
  return (
    <g transform={`translate(${x} ${y})`}>
      <ellipse cx={r * depth} rx={r * 0.9} ry={r} fill={ref(id, "steel")} />
      <ellipse cx={r * depth * 0.8} rx={r * 0.88} ry={r * 0.97} fill="#0A0D13" />
      <g transform={`scale(${k * 0.9} ${k})`}>
        <circle r="96" fill="#07090E" />
        <g style={{ transform: `scale(${0.3 + 0.62 * pack})` }}>
          <circle r="94" fill="#3A241A" />
          <g fill="none" stroke="#7D563C" strokeWidth="2" opacity=".6"><circle r="50" /><circle r="62" /><circle r="74" /><circle r="86" /></g>
        </g>
        <g className={spin} style={style}>
          <path d={PLATE} fill={ref(id, "plate")} fillRule="evenodd" />
          <g fill="none" stroke="#20262F" strokeWidth="3" opacity=".7">{HOLES.map(([hx, hy]) => <circle key={hx} cx={hx} cy={hy} r="23.5" />)}</g>
        </g>
        <path d="M0 0L-81.6-48.6A95 95 0 0 1-48.6-81.6ZM0 0L77 55.6A95 95 0 0 1 55.6 77Z" fill="#fff" opacity=".3" />
        <circle r="97" fill="none" stroke={ref(id, "plate")} strokeWidth="6" />
        <circle r="91" fill="none" stroke="#1C222B" strokeWidth="1.6" opacity=".6" />
        <circle r="20" fill={ref(id, "plate")} stroke="#20262F" strokeWidth="2" />
        <circle r="8" fill="#0B0E14" />
      </g>
    </g>
  );
}
