import type { DataOf } from "../../../web/src/protocol/index.ts";

export type Section = DataOf<"cut">["sections"][number];
export type Placed = { section: Section; start: number; end: number };

/** Where each section of a cut falls, in frames. */
export function placed(sections: readonly Section[]): Placed[] {
  let start = 0;
  return sections.map((section) => {
    const one = { section, start, end: start + section.frames };
    start = one.end;
    return one;
  });
}

/** `m:ss:ff`, the way ALM writes every time. */
export function timecode(frame: number, fps: number): string {
  const base = Math.round(fps);
  const seconds = Math.floor(frame / base);
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${Math.floor(seconds / 60)}:${two(seconds % 60)}:${two(frame % base)}`;
}
