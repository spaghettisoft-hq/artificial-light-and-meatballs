import type { CSSProperties, ReactNode } from "react";
import { Meatball, Noodle, Reel, ref } from "./parts";

/** The small red eye. It looks; it never glows. */
export function Eye({ id, r = 17, lid = 0.3, gaze = [0.28, 0.1] }: { id: string; r?: number; lid?: number; gaze?: readonly [number, number] }) {
  const y = -r + 2 * r * lid;
  return (
    <g>
      <clipPath id={`${id}eye`}><circle r={r} /></clipPath>
      <circle r={r * 1.36} cy={r * 0.12} fill="#140403" opacity=".45" />
      <circle r={r * 1.3} fill={ref(id, "plate")} />
      <circle r={r * 1.06} fill="#0D0304" />
      <g clipPath={ref(id, "eye")}>
        <circle r={r} fill={ref(id, "red")} />
        <circle cx={r * gaze[0]} cy={r * gaze[1]} r={r * 0.42} fill="#1D0204" />
        <circle cx={r * (gaze[0] - 0.24)} cy={r * (gaze[1] - 0.14)} r={r * 0.14} fill="#fff" />
        <path d={`M${-r * 1.1} ${-r * 1.1}H${r * 1.1}V${y}Q0 ${y + r * 0.22} ${-r * 1.1} ${y}Z`} fill="#B9C4D0" stroke="#2B313B" strokeWidth={r * 0.1} />
        {lid >= 1 && <path d={`M${-r * 0.86} ${r * 0.3}Q0 ${r * 0.92} ${r * 0.86} ${r * 0.3}`} fill="none" stroke="#20262F" strokeWidth={r * 0.17} strokeLinecap="round" />}
        <path d={`M${-r} ${-r}H${r}V${Math.min(y - r * 0.55, -r * 0.1)}Q0 ${Math.min(y - r * 0.4, r * 0.1)} ${-r} ${Math.min(y - r * 0.55, -r * 0.1)}Z`} fill="#7C8793" />
      </g>
    </g>
  );
}

const drum = (x0: number, r0: number, x1: number, r1: number) => `M${x0} ${-r0}A${r0 * 0.44} ${r0} 0 0 0 ${x0} ${r0}L${x1} ${r1}A${r1 * 0.44} ${r1} 0 0 0 ${x1} ${-r1}Z`;
/** Where light leaves the lens, in Lens units. */
export const GLASS_X = 78;
export function Lens({ id, on = true }: { id: string; on?: boolean }) {
  return (
    <g>
      <path d={drum(0, 46, 6, 46)} fill={ref(id, "steel")} />
      <ellipse cx="6" rx="20" ry="46" fill={ref(id, "plate")} />
      <path d={drum(6, 33, 24, 33)} fill={ref(id, "gun")} />
      <path d={drum(24, 38, 46, 38)} fill={ref(id, "steel")} />
      <path d="M14-26H34M11-18H31M9-10H28M8-2H27M8 6H27M9 14H28M11 22H31M14 29H34" stroke="#0C0F15" strokeWidth="2.6" opacity=".7" />
      <ellipse cx="46" rx="16.7" ry="38" fill={ref(id, "plate")} />
      <path d={drum(46, 34, 57, 34)} fill={ref(id, "gun")} />
      <path d={drum(57, 37, GLASS_X, 42)} fill={ref(id, "steel")} />
      <ellipse cx={GLASS_X} rx="18.5" ry="42" fill={ref(id, "plate")} />
      <ellipse cx={GLASS_X} rx="17" ry="38.6" fill="#0A1020" />
      <ellipse cx={GLASS_X} rx="15.8" ry="36" fill={ref(id, on ? "glass" : "dead")} />
      {on ? <ellipse cx={GLASS_X - 2} rx="10.5" ry="24" fill="none" stroke="#fff" opacity=".55" /> : <path d="M70-20A16 36 0 0 1 80-31" fill="none" stroke="#BFD8F5" strokeWidth="3" strokeLinecap="round" opacity=".6" />}
    </g>
  );
}

/** Light in haze, axis along +x from 0,0. Stacked wedges soften the edge without a blur. */
export function Beam({ id, len, from = 36, to }: { id: string; len: number; from?: number; to: number }) {
  return (
    <g fill={ref(id, "beam")}>
      {[1.1, 1.07, 1.04, 1.01, 0.98, 0.95, 0.91, 0.86, 0.8, 0.73, 0.65, 0.55, 0.44, 0.32].map((k) => <path key={k} d={`M0 ${-from * k}L${len} ${-to * k}V${to * k}L0 ${from * k}Z`} opacity=".105" />)}
    </g>
  );
}

export interface ProjectorProps {
  id: string;
  on?: boolean;
  legs?: boolean;
  /** 0 is wide open, 1 is shut. */
  lid?: number;
  gaze?: readonly [number, number];
  /** Lens tilt in degrees. Positive droops. */
  tilt?: number;
  spin?: string;
  spinStyle?: CSSProperties;
  packs?: readonly [number, number];
  /** Drawn from the glass outward, behind the lens. */
  light?: ReactNode;
}
/** The whole character. Ball radius 100 at 0,0; about 390 tall and 330 wide with the lens. */
export function Projector({ id, on = true, legs = true, lid = 0.3, gaze = [0.28, 0.1], tilt = -4, spin = "", spinStyle, packs = [0.85, 0.5], light }: ProjectorProps) {
  return (
    <g>
      {legs && (
        <>
          <Noodle d="M-54 74C-86 94-94 134-64 137C-42 138-43 108-62 113" />
          <Noodle d="M50 78C84 92 92 130 64 134C43 135 44 107 62 112" />
          <Noodle d="M-4 92C14 120 10 159-18 158C-40 156-34 128-16 136" w={14} />
        </>
      )}
      <path d="M-44-160L-26-84M62-130L46-82" stroke="#0B0E14" strokeWidth="17" />
      <path d="M-44-160L-26-84M62-130L46-82" stroke="#7C8793" strokeWidth="12" />
      <Reel id={id} x={60} y={-139} r={47} pack={packs[1]} spin={spin} style={spinStyle} />
      <Reel id={id} x={-42} y={-162} r={69} pack={packs[0]} spin={spin} style={spinStyle} />
      <Meatball id={id} />
      <path d="M-56-90A106 106 0 0 1 68-81L58-69A118 118 0 0 0-49-76Z" fill={ref(id, "deck")} />
      <g fill="#E6EDF4" stroke="#20262F" strokeWidth=".8">{[-42, -16, 10, 34, 54].map((x) => <circle key={x} cx={x} cy={-Math.sqrt(97 * 97 - x * x)} r="2.6" />)}</g>
      <g transform="translate(-13 -31) scale(.95 1)"><Eye id={id} lid={lid} gaze={gaze} /></g>
      <g transform={`translate(74 8) rotate(${tilt})`}>
        {light && <g transform={`translate(${GLASS_X} 0)`}>{light}</g>}
        <Lens id={id} on={on} />
        {on && <ellipse cx={GLASS_X} rx="62" ry="104" fill={ref(id, "bloom")} opacity=".7" />}
      </g>
    </g>
  );
}
