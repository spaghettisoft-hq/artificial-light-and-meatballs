import { Beam, Projector } from "./Projector";
import { Frame, spinAt, useArtId, type ArtProps } from "./parts";

const CSS = `.alm-hair{transform-origin:262px 84px;--from:-3deg;--to:4deg;animation:alm-sway 3.4s ease-in-out infinite}.alm-lamp{animation:alm-flicker 2.6s linear infinite}`;

/** Projects: the show is running, there is no film, and there is a noodle in the gate. */
export function EmptyProjects({ size = 320, ...rest }: ArtProps) {
  const id = useArtId();
  return (
    <Frame id={id} w={340} h={210} size={size} {...rest}>
      <style>{CSS}</style>
      <ellipse cx="160" cy="194" rx="150" ry="6" fill="currentColor" opacity=".09" />
      <path d="M262 132V160M262 158L236 193M262 158L288 193M262 158V194" fill="none" stroke="#5C6570" strokeWidth="5" strokeLinecap="round" />
      <path d="M262 20V34" stroke="#5C6570" strokeWidth="5" />
      <rect x="205" y="30" width="114" height="106" rx="3" fill="#20262F" />
      <rect x="210" y="35" width="104" height="96" fill="#EAF6FF" />
      <g className="alm-hair" fill="none" strokeLinecap="round">
        <path d="M239 132C228 104 250 96 256 78C262 58 238 58 241 74C245 94 282 92 279 62" stroke="#0B1228" strokeWidth="9" opacity=".16" />
        <path d="M239 132C228 104 250 96 256 78C262 58 238 58 241 74C245 94 282 92 279 62" stroke="#26345A" strokeWidth="5.5" />
      </g>
      <rect x="200" y="22" width="124" height="12" rx="6" fill={`url(#${id}gun)`} />
      <rect x="204" y="130" width="116" height="7" rx="3.5" fill={`url(#${id}gun)`} />
      <g transform="translate(66 124) scale(.46)">
        <Projector id={id} spin="alm-spin" spinStyle={spinAt(5)} packs={[0.05, 0.05]} tilt={-7} lid={0.42} gaze={[0.42, -0.1]} light={<g className="alm-lamp"><Beam id={id} len={300} to={112} /></g>} />
      </g>
    </Frame>
  );
}
