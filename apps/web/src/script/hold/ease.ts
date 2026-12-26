export const clamp = (value: number, from = 0, to = 1): number => Math.min(to, Math.max(from, value));
export const mix = (from: number, to: number, part: number): number => from + (to - from) * part;
export const ease = (part: number): number => (part < 0.5 ? 4 * part ** 3 : 1 - (-2 * part + 2) ** 3 / 2);
export const settle = (part: number): number => 1 - (1 - part) ** 3;
/** How far it is. What began before he came has long ended. */
export const between = (now: number, from: number, to: number): number => (from === Number.NEGATIVE_INFINITY ? 1 : clamp((now - from) / (to - from)));
