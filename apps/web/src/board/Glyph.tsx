import type { Angle, Framing } from "./camera";

/** Somebody in front of a camera, as large as each framing makes them. The feet are at 34, the eyes at 6. */
const Person = () => (
  <>
    <circle cx="0" cy="5" r="4.4" />
    <path d="M-7.2 21 C-7.2 13.6 -4.6 11 0 11 C4.6 11 7.2 13.6 7.2 21 L5.4 21 L4.6 34 L0.9 34 L0 24 L-0.9 34 L-4.6 34 L-5.4 21 Z" />
  </>
);

/** Where the person stands and how much of them the frame holds. */
const SIZES: Record<Framing, string> = {
  wide: "translate(24 11) scale(0.36)",
  full: "translate(24 3.4) scale(0.62)",
  medium: "translate(24 4) scale(1.15)",
  close: "translate(24 4.5) scale(1.8)",
  tight: "translate(24 -2) scale(3.1)",
};

export function FramingGlyph({ framing }: { framing: Framing }) {
  return (
    <Screen>
      {framing === "wide" && <path className="glyph-line" d="M2 23.3H46" />}
      <g transform={SIZES[framing]}>
        <Person />
        {(framing === "close" || framing === "tight") && <path className="glyph-gap" d="M-1.5 4.2a.6.6 0 1 0 .01 0ZM1.5 4.2a.6.6 0 1 0 .01 0Z" />}
      </g>
    </Screen>
  );
}

export function AngleGlyph({ angle }: { angle: Angle }) {
  return (
    <Screen>
      {angle === "low" && (
        <>
          <path className="glyph-line" d="M2 24H46M9 24L20 27M39 24L28 27" />
          <path d="M24 1.8a2.3 2.3 0 1 0 .01 0ZM20.2 10.4C20.6 7.8 22 7.2 24 7.2s3.4.6 3.8 3.2L28.6 15 33.4 27H26.4L24 17.5 21.6 27H14.6L19.4 15Z" />
        </>
      )}
      {angle === "eye" && (
        <>
          <path className="glyph-line" d="M2 9.5H46" />
          <g transform="translate(24 4) scale(1.02)">
            <Person />
          </g>
        </>
      )}
      {angle === "high" && (
        <>
          <path className="glyph-line" d="M2 4H46M12 4L4 25M36 4L44 25" />
          <path d="M24 4.2a5.4 5.4 0 1 0 .01 0ZM15.6 18.8C16 16.6 19 15.8 24 15.8s8 .8 8.4 3L27.2 26H24.6L24 23.4 23.4 26H20.8Z" />
        </>
      )}
      {angle === "above" && (
        <>
          <path className="glyph-line" d="M4 7H44M4 20H44M14 2V25M34 2V25" />
          <rect x="12.5" y="10" width="23" height="8.5" rx="4.25" />
          <circle className="glyph-gap" cx="24" cy="13.5" r="7" />
          <path d="M24 7.7a5.8 5.8 0 1 0 .01 0ZM22.7 19.8h2.6L24 22.2Z" />
        </>
      )}
      {angle === "shoulder" && (
        <>
          <g transform="translate(31 6) scale(0.9)">
            <Person />
          </g>
          <path className="glyph-near" d="M0 27V13.5C2 11.8 4 11.4 5 11.2 3.2 9.6 2.6 7.6 3 5.2 3.5 2.4 6 1 9 1.2c3.2.2 5.2 2.4 5 5.6-.1 2-.9 3.4-2.2 4.6 5.2.8 8.2 5 8.6 15.6Z" />
        </>
      )}
    </Screen>
  );
}

/** A frame of film, 16 by 9. Whatever is outside it is cut off, as a camera does. */
function Screen({ children }: { children: React.ReactNode }) {
  return (
    <svg className="glyph" viewBox="0 0 48 27" aria-hidden="true">
      {children}
    </svg>
  );
}
