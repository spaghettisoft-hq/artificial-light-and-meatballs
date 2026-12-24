import { keep, keepUntilSaved, kept } from "../shell/kept";
import type { Film, NoteTarget } from "../film";
import { type DataOf, newId } from "../protocol";
import type { Store } from "../store";
import { setStatus } from "../story/scenes";
import type { Note } from "./note-stage";
import { placeOrder } from "./orders";

/** What can happen to notes, findings, scenes and cuts in this room. Each is one step for Cmd+Z. */

type NewNote = { body: string; target: NoteTarget } & ({ source: "owner" } | { source: "guest"; guest?: string | undefined });

export function leaveNote(store: Store, projectId: string, { body, target, ...from }: NewNote): string {
  const id = newId();
  const guest = from.source === "guest" && from.guest ? { seat: from.guest } : {};
  const data = { body, target, state: "draft", source: from.source, ...guest } as const;
  store.change(from.source === "guest" ? "Leave a reaction" : "Leave a note", (tx) => tx.create("note", { id, projectId, data }));
  return id;
}

export function deleteNote(store: Store, { id }: Note): void {
  store.change("Delete a note", (tx) => tx.delete(id));
}

/** A finding or a reaction that the director wants done. It goes with the next batch. */
export function takeNote(store: Store, { id }: Note): void {
  store.change("Take a note", (tx) => tx.patch("note", id, { state: "queued" }));
}

export const NO_REASON = "They didn't say why.";

/** Out of the way, but not gone. A finding needs a reason on record, so it gets this one until he gives his own. */
export function dismissNote(store: Store, { id, data }: Note, why = NO_REASON): void {
  store.change(data.source === "panel" ? "Dismiss a finding" : "Let a note go", (tx) => tx.patch("note", id, { state: "superseded", dismissedWhy: why }));
}

export function explainDismissal(store: Store, id: string, why: string): void {
  // What he settled on takes the place of what he had half typed, so a page killed now can only find that.
  keep(whyName(id), why);
  // A page killed after this was saved finds it once more. It is on record already.
  if (store.get("note", id)?.data.dismissedWhy !== why) store.change("Say why", (tx) => tx.patch("note", id, { dismissedWhy: why }));
  keepUntilSaved(store, whyName(id));
}

/** Where a reason waits while he types it. It becomes one step when he is done. */
export const whyName = (id: string): string => `why.${id}`;

/** Reasons that a closed page left half typed. Their field doesn't come back, so they go on record as they are. */
export function explainUnfinished(store: Store, projectId: string): void {
  for (const { id, data } of store.list("note", projectId)) {
    const why = data.state === "superseded" ? kept(whyName(id)) : null;
    if (why === null) continue;
    if (why.trim()) explainDismissal(store, id, why.trim());
    else keep(whyName(id), null);
  }
}

/**
 * Sends notes to the crew. An approved scene goes back to Revise in the same step, because the crew
 * may not open it, and he hears about it once.
 */
export function sendNotes(store: Store, projectId: string, notes: readonly Note[]): void {
  if (notes.length === 0) return;
  const locked = lockedScenes(store, notes);
  store.change(`Send ${countNotes(notes.length)}`, (tx) => {
    for (const { id, data } of notes) {
      if (data.state === "draft") tx.patch("note", id, { state: "queued" });
      if (data.state === "failed") tx.patch("note", id, { state: "sent", reply: null });
    }
    for (const { id } of locked) tx.patch("scene", id, { status: "revise" });
  });
  sayUnlocked(store, locked);
  placeOrder(projectId, notes.map(({ id }) => id));
}

/** Not quite. His answer goes under the note, and it is work again. */
export function reopenNote(store: Store, note: Note, answer: string): void {
  if (!note.projectId) return;
  const locked = lockedScenes(store, [note]);
  const body = answer.trim() ? `${note.data.body}\n${answer.trim()}` : note.data.body;
  store.change("Reopen a note", (tx) => {
    tx.patch("note", note.id, { state: "sent", body, reply: null, resultChangeId: null });
    for (const { id } of locked) tx.patch("scene", id, { status: "revise" });
  });
  sayUnlocked(store, locked);
  placeOrder(note.projectId, [note.id]);
}

/** A note that is over can't be opened again, so more about it is a new note on the same spot. */
export function followUp(store: Store, note: Note, answer: string): string | null {
  const { projectId, data } = note;
  if (!projectId || !answer.trim()) return null;
  const [about = ""] = data.body.split("\n");
  return leaveNote(store, projectId, { body: `${answer.trim()}\nAbout an earlier note, “${about}”.`, target: data.target, source: "owner" });
}

export const countNotes = (count: number): string => (count === 1 ? "1 note" : `${count} notes`);

function lockedScenes(store: Store, notes: readonly Note[]) {
  const ids = new Set(notes.map(({ data }) => data.target.sceneId));
  return [...ids].flatMap((id) => store.get("scene", id) ?? []).filter(({ data }) => data.status === "approved");
}

function sayUnlocked(store: Store, locked: ReturnType<typeof lockedScenes>): void {
  const [first] = locked;
  if (!first) return;
  const names = locked.length === 1 ? `“${first.data.title || "That scene"}” is` : `${locked.length} approved scenes are`;
  store.say(`${names} back to Revise, so the crew can work on ${locked.length === 1 ? "it" : "them"}.`);
}

/**
 * He looked at it. This is not an edit, so it goes straight to the studio and stays out of Cmd+Z.
 * If the studio is away, the mark comes back and nothing else is lost.
 */
export async function markSeen(store: Store, { id, rev }: Note): Promise<void> {
  const ops = [{ op: "patch" as const, id, baseRev: rev, patch: { state: "seen" } }];
  await store.api.send({ id: newId(), label: "Look at a finished note", ops }, { keepalive: true });
}

export type Verdict = DataOf<"scene">["status"];

/** `film` is what he is watching. It can be an earlier cut, and an approval keeps what he saw. */
export function judgeScene(store: Store, sceneId: string, verdict: Verdict, film?: Film): void {
  const status = store.get("scene", sceneId)?.data.status;
  if (!status || status === verdict) return;
  // An approved scene opens through Revise, so that opening one is always on the record.
  if (status === "approved" && verdict === "open") setStatus(store, [sceneId], "revise");
  setStatus(store, [sceneId], verdict, film);
}

/** Locks the cut for good, with his word that it sounds right. */
export function approveCut(store: Store, cutId: string): void {
  const cut = store.get("cut", cutId);
  if (!cut) return;
  const soundCheck = cut.data.soundCheck ?? { at: new Date().toISOString() };
  store.change(`Approve ${cut.data.name}`, (tx) => tx.patch("cut", cutId, { status: "approved", soundCheck }));
}
