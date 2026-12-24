import { Projector } from "./Projector";
import { Frame, Noodle, useArtId, type ArtProps } from "./parts";

const CSS = `.alm-plug{transform-origin:226px 178px;animation:alm-reach 5s ease-in-out infinite}
@keyframes alm-reach{0%,50%,100%{transform:none}58%{transform:translateX(5px) rotate(-3deg)}64%{transform:translateX(3px)}72%{transform:translateX(6px) rotate(-3deg)}84%{transform:none}}`;

/** Offline: the plug is out. The socket is as surprised as anyone. */
export function Offline({ size = 320, ...rest }: ArtProps) {
  const id = useArtId();
  return (
    <Frame id={id} w={340} h={210} size={size} {...rest}>
      <style>{CSS}</style>
      <ellipse cx="150" cy="198" rx="140" ry="5.5" fill="currentColor" opacity=".09" />
      <g>
        <rect x="282" y="112" width="46" height="66" rx="7" fill="#AEBBCB" /><rect x="282" y="110" width="46" height="65" rx="7" fill="#F4F9FF" />
        <circle cx="305" cy="119" r="1.8" fill="#8D98A5" /><circle cx="305" cy="167" r="1.8" fill="#8D98A5" />
        <rect x="294" y="131" width="5" height="12" rx="1.5" fill="#20262F" /><rect x="311" y="131" width="5" height="12" rx="1.5" fill="#20262F" /><circle cx="305" cy="154" r="4.6" fill="#20262F" />
      </g>
      <Noodle d="M56 150C20 156 12 190 48 192C84 194 92 180 120 184C142 187 138 200 158 196C180 191 176 172 204 178" w={8} />
      <g transform="translate(96 122) scale(.47)"><Projector id={id} on={false} lid={0.36} gaze={[0.44, 0.34]} tilt={12} packs={[0.55, 0.55]} /></g>
      <g className="alm-plug">
        <Noodle d="M202 178C210 180 216 179 224 178" w={8} />
        <path d="M222 168H240Q250 168 250 178Q250 188 240 188H222Q216 178 222 168Z" fill="#33405A" stroke="#0E1730" strokeWidth="1.6" /><path d="M224 171H240" stroke="#8795A6" strokeWidth="2" strokeLinecap="round" />
        <path d="M250 173H263M250 183H263" stroke="#D9A441" strokeWidth="3.6" strokeLinecap="round" />
      </g>
    </Frame>
  );
}
