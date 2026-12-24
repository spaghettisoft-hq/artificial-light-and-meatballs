import "./doing.css";
import type { Work } from "./jobs";

/** What it is doing, in its own words. A caret says it is alive. */
export function Doing({ work, fallback = "On it" }: { work: Work; fallback?: string }) {
  const text = work.status === "waiting" ? "Waiting for the studio" : (work.progress?.message ?? fallback);
  return (
    <p className="doing" key={text}>
      {text}
      <span className="caret" aria-hidden="true" />
    </p>
  );
}
