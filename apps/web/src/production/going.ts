import { askedInRuns } from "../crew/jobs";
import type { EntityOf, Kind } from "../protocol";
import { writersWords } from "../settings/words";
import { type Reader, same, type Store, useSelect } from "../store";
import { writersIn } from "../writers/rounds";
import { isDrawable } from "./drawing";
import { lastRun, type Run } from "./run";

/** The newest run of a film, from the moment he pressed and before the studio knows of it. */
export function runNow(store: Store, projectId: string): Run | undefined {
  return lastRun(withAsked(store, projectId), projectId);
}

export const useRun = (projectId: string): Run | undefined => useSelect((store) => runNow(store, projectId), same);

/** The film with the work he asked for that the studio has not heard about. */
export function withAsked(store: Store, projectId: string): Reader {
  const known = new Set(store.list("job", projectId).map(({ id }) => id));
  const asked = askedInRuns(store, projectId).filter(({ id }) => !known.has(id));
  if (asked.length === 0) return store;
  const jobs = asked.map(({ id, type, input }) => ({ kind: "job", id, projectId, rev: 0, updatedAt: "", data: { type, input, status: "queued", attempt: 0 } }) as unknown as EntityOf<"job">);
  return {
    get: (kind, id) => store.get(kind, id),
    // Only a job can be on its way here.
    list: <K extends Kind>(kind: K, project?: string | null) => (kind === "job" ? ([...store.list(kind, project), ...jobs] as EntityOf<K>[]) : store.list(kind, project)),
  };
}

export type Step = { id: Run["step"]; text: string; state: "done" | "now" | "next" };

/** What a run goes through, in his words. One that begins with a script, or only draws, has fewer steps. */
export function stepsOf(store: Store, projectId: string, run: Run): Step[] {
  const jobs = withAsked(store, projectId).list("job", projectId).filter(({ data }) => data.input.run === run.id);
  const of = (type: string) => jobs.find(({ data }) => data.type === type)?.data;
  const write = of("write");
  const isHis = write?.input.from === "idea";
  /** What is done with it before the studio has words for that. The editor has a table of its own. */
  const doing = isHis ? "Breaking it into scenes" : write?.input.pitchId ? "Turning the pitch into scenes" : undefined;
  const words = { drafts: writersWords(writersIn(store, of("pitch")?.input).length), script: isHis ? "Scenes" : "One script", drawings: "Drawings" } as const;
  const order = ["drafts", "script", "drawings"] as const;
  const from = of("pitch") ? 0 : write ? 1 : 2;
  const now = order.indexOf(run.step);
  return order.slice(from, isDrawable(store, projectId) ? 3 : 2).map((step, index) => {
    const at = index + from;
    if (at !== now) return { id: step, text: words[step], state: at < now ? "done" : "next" };
    if (step === "drawings") return { id: step, text: drawingWords(run, jobs.filter(({ data }) => data.type === "draw" && ["queued", "running"].includes(data.status) && !isInLine(data.progress?.message)).length), state: "now" };
    return { id: step, text: (step === "script" && (write?.progress?.message ?? doing)) || words[step], state: "now" };
  });
}

/** The worker's words for a drawing that waits for the one it follows. */
const isInLine = (message = ""): boolean => /^(Waiting|Next in line)/.test(message);

/** "Drawing 5 and 6 of 7", or "Drawing 2 to 5 of 7". */
function drawingWords({ drawn, missing, of }: Run, live: number): string {
  const first = Math.min(drawn + missing + 1, of);
  const last = Math.min(first + Math.max(live, 1) - 1, of);
  return `Drawing ${first}${last > first ? `${last > first + 1 ? " to" : " and"} ${last}` : ""} of ${of}`;
}
