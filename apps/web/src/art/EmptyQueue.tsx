import { Projector } from "./Projector";
import { Frame, Noodle, useArtId, type ArtProps } from "./parts";

const CSS = `.alm-doze{transform-origin:128px 192px;animation:alm-breathe 4.8s ease-in-out infinite}.alm-z{animation:alm-z 4.8s ease-in-out infinite both}
@keyframes alm-z{0%{opacity:0;transform:translate(-8px,14px)}30%,65%{opacity:1}100%{opacity:0;transform:translate(9px,-16px)}}
@media (prefers-reduced-motion:reduce){.alm-z{opacity:1}}`;

/** Queue: nothing to run, so he is asleep. He snores pasta. */
export function EmptyQueue({ size = 320, ...rest }: ArtProps) {
  const id = useArtId();
  const z = (x: number, y: number, k: number, delay: number) => (
    <g key={x} transform={`translate(${x} ${y}) scale(${k})`}><g className="alm-z" style={{ animationDelay: `${delay}s` }}><Noodle d="M-15-15C-5-19 7-12 16-16C8-5-8 5-15 15C-4 11 6 19 17 14" w={8} /></g></g>
  );
  return (
    <Frame id={id} w={340} h={210} size={size} {...rest}>
      <style>{CSS}</style>
      <ellipse cx="136" cy="197" rx="86" ry="6" fill="currentColor" opacity=".09" />
      <g className="alm-doze">
        <g transform="translate(120 130) rotate(9) scale(.47)"><Projector id={id} on={false} lid={1} tilt={24} packs={[0.02, 0.95]} /></g>
        <path d="M181 74C206 78 212 110 204 134C197 156 222 160 226 176C230 193 206 199 202 188" fill="none" stroke="#4A352A" strokeWidth="6" strokeLinecap="round" />
        <path d="M181 74C206 78 212 110 204 134C197 156 222 160 226 176C230 193 206 199 202 188" fill="none" stroke="#E2B88C" strokeWidth="3.4" strokeDasharray="1.4 2.8" />
      </g>
      {z(222, 78, 0.62, 0)}{z(254, 52, 0.85, 0.7)}{z(294, 26, 1.1, 1.4)}
    </Frame>
  );
}
