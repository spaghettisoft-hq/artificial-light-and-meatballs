import type { ReactNode } from "react";

const HEAD = "M-44 70C-52 28-34-4 0-4S52 28 44 70Z";
/** The back of a head in the dark, with a little of the picture on its edge. */
const DARK = { fill: "#0a1122", stroke: "#26365a", strokeWidth: 1.6 } as const;

/** Who came. The regulars from the panel, seen from behind, and a chef in the worst possible seat. */
const HOUSE: readonly { x: number; y: number; wears: ReactNode }[] = [
  { x: 92, y: 40, wears: null },
  { x: 226, y: 48, wears: <path d="M-46 44C-60-26 60-26 46 44M-54 38h14v26h-14ZM40 38h14v26H40Z" {...DARK} /> },
  { x: 372, y: 42, wears: <g {...DARK}><path d="M-46 36C-50-16-24-18 0-18S50-16 46 36Z" /><circle cx="-46" cy="40" r="11" /><circle cx="46" cy="40" r="11" /><circle cx="-44" cy="60" r="11" /><circle cx="44" cy="60" r="11" /></g> },
  { x: 508, y: 50, wears: <g {...DARK}><path d="M-34 0C-34-14-30-20-32-34C-58-40-52-74-26-70C-18-90 18-90 26-70C52-74 58-40 32-34C30-20 34-14 34 0Z" /></g> },
  { x: 650, y: 44, wears: <g {...DARK}><path d="M-52 10C-30 2 30 2 52 10L46 18C26 10-26 10-46 18Z" /><path d="M-30 6C-30-28 30-28 30 6Z" /></g> },
  { x: 786, y: 40, wears: <g {...DARK}><path d="M52 34h34l-6 40H58Z" /><circle cx="58" cy="32" r="7" /><circle cx="69" cy="27" r="8" /><circle cx="80" cy="32" r="7" /></g> },
];

/** The front row, once the lights are down. When the lights come up they duck, as people do who were told not to sit there. */
export function HouseSeats() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 880 110" className="alm-seats" aria-hidden="true">
      {HOUSE.map(({ x, y, wears }, seat) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <g className="alm-seat" style={{ "--seat": seat }}>
            <path d={HEAD} {...DARK} />
            {wears}
          </g>
        </g>
      ))}
    </svg>
  );
}
