import { PanelSeat, type SeatId } from "./Face";
import { Frame, useArtId, type ArtProps } from "./parts";

const PARTS: readonly { seat: SeatId; as: string; x: number; turn: number }[] = [
  { seat: "brandAndClaims", as: "HIM", x: 12, turn: -2 },
  { seat: "rightsAndLikeness", as: "HER", x: 122, turn: 2 },
  { seat: "soundOff", as: "THE DOG", x: 230, turn: -1.5 },
];

/** Cast: three headshots on the wall, and one meatball with ambition. */
export function EmptyCast({ size = 320, ...rest }: ArtProps) {
  const id = useArtId();
  return (
    <Frame id={id} w={340} h={170} size={size} {...rest}>
      {PARTS.map(({ seat, as, x, turn }) => (
        <g key={as} transform={`translate(${x} 18) rotate(${turn} 48 0)`}>
          <rect x="3" y="4" width="96" height="124" rx="2" fill="#050B18" opacity=".4" />
          <rect width="96" height="124" rx="2" fill="#F4F0E6" />
          <rect x="7" y="7" width="82" height="88" fill="#26345A" />
          <g transform="translate(10 14)">
            <PanelSeat seat={seat} size={76} />
          </g>
          <text x="48" y="115" fontSize="17" textAnchor="middle" fill="#1C222B" fontFamily="'Bebas Neue','Arial Narrow',sans-serif" letterSpacing=".6">{as}</text>
          <circle cx="48" cy="2" r="5" fill="#D9483B" />
          <circle cx="46.5" cy=".5" r="1.5" fill="#fff" opacity=".7" />
        </g>
      ))}
    </Frame>
  );
}
