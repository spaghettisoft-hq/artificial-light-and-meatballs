import { Beam, Projector } from "./Projector";
import { Frame, ref, useArtId, type ArtProps } from "./parts";

/** The studio mark without its badge. At 40 pixels and below it drops to a simpler drawing with no legs or rivets. */
export function ProjectorMark({ size = 240, beam = true, ...rest }: ArtProps & { beam?: boolean }) {
  const id = useArtId();
  if (typeof size === "number" && size <= 40) {
    const reel = (x: number, y: number, r: number) => (
      <g transform={`translate(${x} ${y})`}>
        <circle r={r} fill={ref(id, "plate")} />
        <g fill="#10182E">{[0, 1, 2, 3, 4].map((i) => { const t = (i * 72 - 90) * (Math.PI / 180); return <circle key={i} cx={r * 0.57 * Math.cos(t)} cy={r * 0.57 * Math.sin(t)} r={r * 0.21} />; })}</g>
      </g>
    );
    return (
      <Frame id={id} w={32} h={32} size={size} {...rest}>
        {beam && <path d="M20 18.6L32 11V31L20 25Z" fill={ref(id, "beam")} />}
        {reel(9, 8, 6.4)}
        {reel(19.4, 9.6, 4.2)}
        <g transform="translate(10.4 21.8) scale(.086)"><Ball id={id} /></g>
        <path d="M15.8 17.2H18V18.2H21.4V25.4H18V26.4H15.8Z" fill={ref(id, "steel")} />
        <rect x="20.6" y="17.8" width="1.6" height="8" rx=".8" fill="#DDF4FF" />
        <circle cx="10" cy="20" r="2.4" fill="#E7EEF5" /><circle cx="10.2" cy="20.2" r="1.6" fill="#E5231C" />
      </Frame>
    );
  }
  return (
    <Frame id={id} w={400} h={410} size={size} {...rest}>
      <g transform="translate(122 240)"><Projector id={id} light={beam ? <Beam id={id} len={150} to={82} /> : null} /></g>
    </Frame>
  );
}
const Ball = ({ id }: { id: string }) => <circle r="100" fill={ref(id, "meat")} />;
