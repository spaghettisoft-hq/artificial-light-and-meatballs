const TONES = {
  Open: "quiet",
  Revise: "attention",
  Approved: "done",
  Running: "live",
  Waiting: "quiet",
  Working: "live",
  Done: "done",
  Failed: "danger",
  "Not done": "danger",
  "Take a look": "done",
  "Big one": "attention",
  "Temp music": "attention",
  Draft: "quiet",
  Ready: "done",
  Cleared: "done",
  Temp: "attention",
  Unknown: "quiet",
  Blocked: "danger",
} as const;

export type Status = keyof typeof TONES;

/** Status is always a word. The mark in front repeats it for a quick scan. */
export function StatusWord({ status }: { status: Status }) {
  return (
    <span className="status-word" data-tone={TONES[status]}>
      <span className="status-mark" aria-hidden="true" />
      {status}
    </span>
  );
}
