import type { EntityOf } from "../protocol";
import type { Order } from "./orders";

export type Note = EntityOf<"note">;

/**
 * Where a note is, as the director sees it.
 *
 *   draft     his own words, private
 *   accepted  somebody else's note that he wants done. It goes with the next batch
 *   guest     left in the room, for him to take or leave
 *   finding   from the panel, for him to take or leave
 *   waiting   sent, and nobody has started
 *   working   somebody is on it
 *   failed    somebody tried, or nobody could
 *   done      finished, and he has not looked yet
 *   log       over
 */
export type NoteStage = "draft" | "accepted" | "guest" | "finding" | "waiting" | "working" | "failed" | "done" | "log";

export type Crew = {
  /** Notes in a job that is still going, or in an order that is on its way. */
  busy: ReadonlySet<string>;
  /** Notes whose last job stopped, with the reason. */
  stopped: ReadonlyMap<string, string>;
};

/** Reads who is on what from the jobs. They sort by age, so a later one has the last word. */
export function crewOf(jobs: readonly EntityOf<"job">[], orders: readonly Order[]): Crew {
  const busy = new Set<string>();
  const stopped = new Map<string, string>();
  const sorted = jobs.filter(({ data }) => data.type === "notes").sort((a, b) => a.id.localeCompare(b.id));
  for (const { data } of sorted) {
    const going = data.status === "queued" || data.status === "running";
    for (const id of idsIn(data.input.noteIds)) {
      if (going) busy.add(id);
      else busy.delete(id);
      if (data.status === "failed") stopped.set(id, data.error ?? "The crew had to stop.");
      else stopped.delete(id);
    }
  }
  for (const id of orders.flatMap(({ noteIds }) => noteIds)) {
    busy.add(id);
    stopped.delete(id);
  }
  return { busy, stopped };
}

const idsIn = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id) => typeof id === "string") : []);

export function stageOf({ id, data }: Pick<Note, "id" | "data">, { busy, stopped }: Crew): NoteStage {
  switch (data.state) {
    case "draft":
      return data.source === "panel" ? "finding" : data.source === "owner" ? "draft" : "guest";
    case "queued":
      return busy.has(id) ? "waiting" : "accepted";
    case "sent":
      return stopped.has(id) ? "failed" : "waiting";
    case "working":
      return stopped.has(id) ? "failed" : "working";
    case "failed":
      return busy.has(id) ? "waiting" : "failed";
    case "done":
      return "done";
    case "seen":
    case "superseded":
      return "log";
  }
}

export type Groups = Record<NoteStage, Note[]>;

/** Every note by stage, each in the order of the film. Notes about the whole film come first. */
export function groupNotes(notes: readonly Note[], crew: Crew, frameOf: (note: Note) => number | undefined): Groups {
  const groups: Groups = { draft: [], accepted: [], guest: [], finding: [], waiting: [], working: [], failed: [], done: [], log: [] };
  for (const note of notes) groups[stageOf(note, crew)].push(note);
  const at = new Map(notes.map((note) => [note.id, frameOf(note) ?? -1]));
  for (const group of Object.values(groups)) {
    group.sort((a, b) => (at.get(a.id) ?? -1) - (at.get(b.id) ?? -1) || a.id.localeCompare(b.id));
  }
  groups.log.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return groups;
}
