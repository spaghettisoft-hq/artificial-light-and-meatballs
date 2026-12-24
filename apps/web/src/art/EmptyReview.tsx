import { Frame, Meatball, useArtId, type ArtProps } from "./parts";

const CSS = `.alm-note{transform-origin:170px 40px;--from:-1.4deg;--to:1.8deg;animation:alm-sway 4.4s ease-in-out infinite}.alm-steam{animation:alm-steam 3.8s ease-in-out infinite both}
@keyframes alm-steam{0%{opacity:0;transform:translateY(8px)}45%{opacity:.5}100%{opacity:0;transform:translateY(-12px)}}`;

/** Review: every note is done. Stick a fork in it. */
export function EmptyReview({ size = 320, ...rest }: ArtProps) {
  const id = useArtId();
  const note = (turn: number, x: number, y: number, fill: string, edge: string, check: boolean) => (
    <g transform={`translate(${x} ${y}) rotate(${turn})`}>
      <path d="M-32-28H32V19L22 29H-32Z" fill={fill} /><path d="M32 19H22V29Z" fill={edge} />
      <path d="M-22-14H20M-22-4H10" stroke={edge} strokeWidth="3.4" strokeLinecap="round" />
      {check && <path d="M-15 11L-5 20L15-1" fill="none" stroke="#2F7D3B" strokeWidth="6.5" strokeLinecap="round" strokeLinejoin="round" />}
    </g>
  );
  const fork = "M163 6a7 7 0 0 1 14 0L175 54C176 62 187 62 187 72V112a3 3 0 0 1-6 0V80a2.6 2.6 0 0 0-5.2 0V112a3 3 0 0 1-6 0V80a2.6 2.6 0 0 0-5.2 0V112a3 3 0 0 1-6 0V80a2.6 2.6 0 0 0-5.2 0V112a3 3 0 0 1-0.5 0V72C153 62 164 62 165 54Z";
  return (
    <Frame id={id} w={340} h={210} size={size} {...rest}>
      <style>{CSS}</style>
      <ellipse cx="170" cy="199" rx="96" ry="5.5" fill="currentColor" opacity=".09" />
      <ellipse cx="170" cy="185" rx="94" ry="12" fill="#AEBBCB" /><ellipse cx="170" cy="182" rx="94" ry="12" fill="#F4F9FF" /><ellipse cx="170" cy="182" rx="66" ry="7.5" fill="#C6D1DD" />
      <path d="M118 183C122 172 214 170 224 182C230 190 116 193 118 183Z" fill="#A92A1B" />
      <g fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" opacity=".5"><path className="alm-steam" d="M108 140q-6-7 0-14t0-14" /><path className="alm-steam" style={{ animationDelay: "1.3s" }} d="M234 136q-6-7 0-14t0-14" /></g>
      <g transform="translate(170 146) scale(.42)"><Meatball id={id} belt={false} /></g>
      <path d={fork} fill={`url(#${id}deck)`} stroke="#20262F" strokeWidth="1.6" strokeLinejoin="round" />
      <g className="alm-note">
        {note(13, 180, 68, "#8AD5FF", "#3E93E6", false)}
        {note(-12, 158, 66, "#FBEFD4", "#D9BE8B", false)}
        {note(2, 170, 62, "#F7D36B", "#D09A2A", true)}
      </g>
      {/* the fork passes through: handle in front of nothing, neck over the top edge */}
      <path d="M163 6a7 7 0 0 1 14 0L175.7 40H164.3Z" fill={`url(#${id}deck)`} stroke="#20262F" strokeWidth="1.6" strokeLinejoin="round" /><path d="M160 41h20" stroke="#7A5410" strokeWidth="2.6" strokeLinecap="round" />
    </Frame>
  );
}
