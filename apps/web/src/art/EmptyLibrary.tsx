import { Frame, Meatball, Noodle, useArtId, type ArtProps } from "./parts";

const CSS = `.alm-spider{--by:16px;animation:alm-bob 5.2s ease-in-out infinite}.alm-loose{transform-origin:128px 118px;--from:-3deg;--to:5deg;animation:alm-sway 4.1s ease-in-out infinite}`;

/** Library: a bare shelf, one can of film that turns out to be tagliatelle, and whoever moved in. */
export function EmptyLibrary({ size = 320, ...rest }: ArtProps) {
  const id = useArtId();
  const web = "M340 0L236 8M340 0L252 42M340 0L286 74M340 0L322 92";
  return (
    <Frame id={id} w={340} h={210} size={size} {...rest}>
      <style>{CSS}</style>
      <g fill="none" stroke="#E0AC3E" strokeLinecap="round">
        <path d={web} strokeWidth="2.6" />
        <path d="M312 3Q314 9 316 12Q324 15 325 20Q330 23 335 25M284 5Q287 15 293 22Q303 28 307 40Q318 42 329 52M256 7Q260 22 270 32Q284 42 296 60Q310 62 324 78" strokeWidth="2" />
      </g>
      <g className="alm-spider">
        <path d="M270-24V72" stroke="#E0AC3E" strokeWidth="1.8" />
        <g fill="none" stroke="#D0902A" strokeWidth="3.4" strokeLinecap="round"><path d="M260 80C246 72 242 84 238 92M260 86C248 84 246 96 244 104M280 80C294 72 298 84 302 92M280 86C292 84 294 96 296 104" /></g>
        <g transform="translate(270 82) scale(.135)"><Meatball id={id} belt={false} herbs={false} /></g>
        <circle cx="266" cy="82" r="3.4" fill="#F4F9FF" /><circle cx="274" cy="82" r="3.4" fill="#F4F9FF" /><circle cx="265.4" cy="83" r="1.6" fill="#1D0204" /><circle cx="273.4" cy="83" r="1.6" fill="#1D0204" />
      </g>
      {/* shelf */}
      <path d="M52 150V184L78 150ZM262 150V184L236 150Z" fill="#5C6570" />
      <rect x="24" y="142" width="268" height="9" rx="2" fill="#8A5A38" /><rect x="24" y="142" width="268" height="3" rx="1.5" fill="#C48B5C" />
      {/* lid leaning on the can */}
      <g transform="translate(74 101) rotate(-8)"><ellipse rx="35" ry="40" fill={`url(#${id}steel)`} /><ellipse cx="-4" rx="34" ry="39" fill={`url(#${id}plate)`} /><ellipse cx="-4" rx="26" ry="30" fill="none" stroke="#39414C" strokeWidth="1.4" opacity=".6" /><rect x="-22" y="-10" width="36" height="20" rx="2" fill="#F6E7C6" /><path d="M-17-4H9M-17 3H1" stroke="#8A5A38" strokeWidth="2.4" strokeLinecap="round" /></g>
      {/* open can of pasta */}
      <ellipse cx="160" cy="120" rx="50" ry="10" fill="#0E1118" />
      <g fill="none">
        {[[160, 117, 42, 11], [158, 111, 38, 11], [162, 105, 33, 10], [159, 99, 26, 8.5], [161, 94, 17, 6], [160, 90.5, 8, 3]].map(([x, y, rx, ry], i) => (
          <g key={y} transform={`rotate(${i % 2 ? 4 : -4} ${x} ${y})`}>
            <ellipse cx={x} cy={y} rx={rx} ry={ry} stroke="#8A5A12" strokeWidth="8.4" /><ellipse cx={x} cy={y} rx={rx} ry={ry} stroke={i % 2 ? "#F2C14E" : "#E3AC3A"} strokeWidth="6.6" />
            <path d={`M${x! - rx! * 0.8} ${y! + ry! * 0.45}A${rx} ${ry} 0 0 0 ${x! + rx! * 0.3} ${y! + ry! * 0.92}`} stroke="#FFEDB8" strokeWidth="1.6" strokeLinecap="round" />
          </g>
        ))}
      </g>
      <path d="M110 120A50 10 0 0 0 210 120V136A50 9 0 0 1 110 136Z" fill={`url(#${id}deck)`} />
      <path d="M110 120A50 10 0 0 0 210 120" fill="none" stroke="#F4F9FF" strokeWidth="1.6" opacity=".8" />
      <g className="alm-loose"><Noodle d="M138 112C122 106 112 120 112 142C112 168 126 172 122 190C119 202 104 198 109 188" w={6.5} /></g>
    </Frame>
  );
}
