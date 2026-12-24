import { type ArtProps, useArtId } from "./parts";

/** How a small meatball looks at a film. `on` is what it wears, for a seat on the panel. */
export type Mood = "laughing" | "loving" | "lost" | "bored" | "startled";
export type SeatId = "coldViewer" | "continuity" | "brandAndClaims" | "rightsAndLikeness" | "soundOff" | "pace";

const INK = "#20100a";
const LIGHT = "#fbefd4";

function Ball({ id, children, size, title, ...rest }: ArtProps & { id: string; children: React.ReactNode }) {
  const label = title ? { role: "img", "aria-label": title } : { "aria-hidden": true };
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} {...rest} className={`alm-art ${rest.className ?? ""}`} {...label}>
      <radialGradient id={`${id}ball`} cx=".36" cy=".3" r=".8">
        <stop stopColor="#dc8f58" />
        <stop offset=".45" stopColor="#ad592d" />
        <stop offset="1" stopColor="#5b2612" />
      </radialGradient>
      <path d="M54 35c.4 5-2 9.6-5.3 13.4S41 55.4 35.7 56c-5.2.7-11.3.3-15.7-2.4S12.3 46.3 10.7 41.3s-1.3-10.7.8-15.5S18 17.3 22.6 14.8s10.2-3.4 15.4-2.1 9.9 4.3 12.7 8.7S53.7 30 54 35Z" fill={`url(#${id}ball)`} />
      <g fill="#5b2612" opacity=".45">
        <path d="M19 24.5c2-1.8 5-1.4 5.6.2s-1.7 2.7-3.5 2.6-3.4-1.6-2.1-2.8ZM43 45.5c1.6-1.3 4.2-.8 4.4.6s-1.7 2.3-3.2 2-2.3-1.6-1.2-2.6ZM16 42c1.2-1.2 3.4-.8 3.7.4s-1.2 2-2.5 1.7-2-1.3-1.2-2.1Z" />
      </g>
      <path d="M20 20c3.8-3.4 9-4.8 13.5-4.2" stroke="#ffd1a0" strokeWidth="2.2" strokeLinecap="round" fill="none" opacity=".55" />
      {children}
    </svg>
  );
}

function Eyes({ look = [0, 0], lid = 0, y = 31, r = 4.6 }: { look?: readonly [number, number]; lid?: number; y?: number; r?: number }) {
  return (
    <g>
      {[24.5, 40].map((x) => (
        <g key={x}>
          <circle cx={x} cy={y} r={r} fill={LIGHT} />
          <circle cx={x + look[0]} cy={y + look[1]} r={r * 0.46} fill={INK} />
          {lid > 0 && <path d={`M${x - r - 0.6} ${y - r - 0.6}h${2 * r + 1.2}v${(2 * r + 1.2) * lid}h-${2 * r + 1.2}Z`} fill="#8d4522" />}
        </g>
      ))}
    </g>
  );
}

const line = { fill: "none", stroke: INK, strokeWidth: 2.6, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const MOODS: Record<Mood, React.ReactNode> = {
  laughing: (
    <>
      <path d="M19.5 31.5l5-3.5 5 3.5M35 31.5l5-3.5 5 3.5" {...line} />
      <path d="M21 38h22.5c0 7.5-5 11.5-11.2 11.5S21 45.5 21 38Z" fill={INK} />
      <path d="M26 47c1.6-2.4 10.8-2.4 12.5 0-1.7 1.6-4 2.5-6.2 2.5S27.7 48.6 26 47Z" fill="#d9483b" />
    </>
  ),
  loving: (
    <>
      <path d="M24.5 35.5c-4-3-6-5.2-6-7.7 0-3.8 4.7-4.4 6-1.4 1.3-3 6-2.4 6 1.4 0 2.5-2 4.7-6 7.7ZM40 35.5c-4-3-6-5.2-6-7.7 0-3.8 4.7-4.4 6-1.4 1.3-3 6-2.4 6 1.4 0 2.5-2 4.7-6 7.7Z" fill="#d9483b" />
      <path d="M25 41.5c3.5 4.5 11 4.5 14.5 0" {...line} />
    </>
  ),
  lost: (
    <>
      <Eyes look={[1.4, -1.8]} />
      <path d="M19 22.5l8.5 1.8M36 20l8.5-3" {...line} />
      <path d="M26 45.5c2.5-3 4.8 1.8 7.5-.6 1.9-1.7 3.7-1.3 5.5.4" {...line} />
    </>
  ),
  bored: (
    <>
      <Eyes look={[0, 1.2]} lid={0.5} />
      <path d="M26.5 45h12" {...line} />
    </>
  ),
  startled: (
    <>
      <Eyes r={5.8} y={30} />
      <path d="M18 19.5c2-2 5-2.8 8-2.2M38.5 17.3c3-.6 6 .2 8 2.2" {...line} />
      <ellipse cx="32.3" cy="46" rx="4" ry="5" fill={INK} />
    </>
  ),
};

/** A guest's reaction, as a face. */
export function Face({ mood, size = 64, ...rest }: ArtProps & { mood: Mood }) {
  const id = useArtId();
  return (
    <Ball id={id} size={size} {...rest}>
      {MOODS[mood]}
    </Ball>
  );
}

const SEATS: Record<SeatId, React.ReactNode> = {
  // Popcorn, and no idea what this is about.
  coldViewer: (
    <>
      <Eyes look={[0.6, -0.8]} />
      <path d="M28 41.5c2.5 1.6 6 1.6 8.5 0" {...line} />
      <path d="M22.5 49h20l-2.5 14H25Z" fill="#f4f9ff" />
      <path d="M27.5 49h4l-.6 14h-2.4ZM35.5 49h4l-1.7 14h-2.4Z" fill="#d9483b" />
      <g fill="#ffe9a8">
        <circle cx="25" cy="48" r="3.4" />
        <circle cx="30.5" cy="46" r="3.8" />
        <circle cx="36.5" cy="47" r="3.4" />
        <circle cx="41" cy="48.5" r="2.8" />
      </g>
    </>
  ),
  // One large eye, because it holds a magnifying glass.
  continuity: (
    <>
      <circle cx="24.5" cy="31" r="4.4" fill={LIGHT} />
      <circle cx="25.5" cy="31.5" r="2" fill={INK} />
      <path d="M47.5 40.5L55 50.5" stroke="#2a2f38" strokeWidth="5" strokeLinecap="round" />
      <circle cx="41" cy="31" r="10.5" fill="#dff3ff" stroke="#8d98a5" strokeWidth="3" />
      <circle cx="41" cy="31" r="4.6" fill={INK} />
      <circle cx="39.4" cy="29.2" r="1.3" fill="#fff" />
      <path d="M23 45h10" {...line} />
    </>
  ),
  // Dressed for the client.
  brandAndClaims: (
    <>
      <Eyes look={[0.5, 0.2]} />
      <path d="M27 42.5c3 2.4 7.5 2 10-.6" {...line} />
      <path d="M32 54l-10-5.5v11ZM32 54l10-5.5v11Z" fill="#1560b8" />
      <circle cx="32" cy="54" r="2.8" fill="#0e3f7d" />
      <path d="M17 13c4-6 25-6.5 30-.4l-2 3.6c-7-3-19-3-26 .2Z" fill="#1c222b" />
      <path d="M22 10.5c0-6 20-6.5 20 0Z" fill="#2f3742" />
    </>
  ),
  // The wig of an English judge.
  rightsAndLikeness: (
    <>
      <Eyes look={[0, 0.8]} lid={0.260} y={33} />
      <path d="M26.5 45.5c3.6-2 8-2 11.5 0" {...line} />
      <g fill="#e6edf4" stroke="#aebbcb" strokeWidth="1.2">
        <path d="M13 28C11 12 24 6 32 6s21 6 19 22c-4-6-8-9-19-9s-15 3-19 9Z" />
        <circle cx="12" cy="32" r="5" />
        <circle cx="11.5" cy="41" r="5" />
        <circle cx="52" cy="32" r="5" />
        <circle cx="52.5" cy="41" r="5" />
      </g>
    </>
  ),
  // Hears nothing, on purpose.
  soundOff: (
    <>
      <Eyes look={[0.8, 0]} />
      <path d="M27 44.5h10.5" {...line} />
      <path d="M11 32C10 14 21 7.5 32 7.5S54 14 53 32" fill="none" stroke="#1c222b" strokeWidth="4" />
      <rect x="5.5" y="26" width="10" height="17" rx="5" fill="#ff8f2a" />
      <rect x="48.5" y="26" width="10" height="17" rx="5" fill="#ff8f2a" />
    </>
  ),
  // Looking at its watch.
  pace: (
    <>
      <Eyes look={[1.5, 1.9]} lid={0.2} />
      <path d="M25.5 43.5l9 .8" {...line} />
      <circle cx="47" cy="51" r="10" fill="#f4f9ff" stroke="#8d98a5" strokeWidth="3" />
      <path d="M44.5 39h5v-3h-5Z" fill="#8d98a5" />
      <path d="M47 45.5V51l4 2.5" {...line} strokeWidth="2.2" />
    </>
  ),
};

/** Who said it. Six regulars with one job each. */
export function PanelSeat({ seat, size = 40, ...rest }: ArtProps & { seat: SeatId }) {
  const id = useArtId();
  return (
    <Ball id={id} size={size} {...rest}>
      {SEATS[seat]}
    </Ball>
  );
}
