import { Projector } from "./Projector";
import { Frame, useArtId, type ArtProps } from "./parts";

const TAPE = { fill: "none", stroke: "#F2C14E", strokeWidth: 4, strokeDasharray: "13 5" } as const;

/** Sets: tape on the floor where the door and the tree will be, and a professional on his mark. */
export function EmptySets({ size = 320, ...rest }: ArtProps) {
  const id = useArtId();
  const word = (text: string, x: number, y: number) => (
    <text x={x} y={y} fontSize="15" textAnchor="middle" fill="#F2C14E" fontFamily="'Bebas Neue','Arial Narrow',sans-serif" letterSpacing=".8">{text}</text>
  );
  return (
    <Frame id={id} w={340} h={200} size={size} {...rest}>
      <path d="M30 188V74H84V188" {...TAPE} />
      {word("DOOR", 57, 135)}
      <path d="M254 188H316M285 166A31 31 0 1 1 285.1 166" {...TAPE} />
      {word("TREE", 285, 140)}
      <path d="M142 184L178 194M178 184L142 194" stroke="#F2C14E" strokeWidth="5" strokeLinecap="round" />
      <g transform="translate(152 118) scale(.44)">
        <Projector id={id} on={false} lid={0.42} gaze={[0.1, -0.2]} tilt={2} />
      </g>
    </Frame>
  );
}
