import type { KeptLine } from "./typed";

/**
 * Words that a crash left can be older than what the line says by now, because he wrote it again since, or
 * somebody else did. Then they go under those: saved first, and what the line said again on top, so that
 * undo has them. Ask before any of the lines is saved, because saving one changes what `says` finds.
 *
 * No clock can tell, because this device's and the studio's differ. A line that still says what it said at
 * his last letter was not written since, and any other was.
 */
export function olderThanNow(lines: readonly KeptLine[], says: (line: KeptLine) => string | undefined): (line: KeptLine, now: string | undefined) => now is string {
  const older = new Set(
    lines.filter((line) => {
      const now = says(line);
      return Boolean(now?.trim()) && ![line.says, line.before, line.words].includes(now);
    }),
  );
  return (line, now): now is string => now !== undefined && older.has(line);
}

export const olderLine = (words: string, says: string): string =>
  words.trim() ? `“${words}” was still on this device from before. “${says}” is newer and stays. Undo brings the older one back.` : `“${says}” stays. It is newer than what this device still had from before.`;
