import type { Reworded } from "./sanitize";

/** What ALM put another way for the filter of whoever makes the clip. The script still says it as he wrote it. */
export function Rewordings({ changes }: { changes: readonly Reworded[] }) {
  if (changes.length === 0) return null;
  return (
    <p className="prompt-added" translate="no">
      <b>Put another way for the safety filter</b> {changes.map(({ from, to }) => `“${from}” goes out as “${to}”`).join(", ")}. Your script stays as it is.
    </p>
  );
}
