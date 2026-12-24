import type { DataOf, EntityOf } from "../protocol";
import type { Store } from "../store";

export type Rights = DataOf<"asset">["rights"];
type Asset = EntityOf<"asset">;

/** In key order: 1 to 4. */
export const RIGHTS: readonly { value: Rights; label: "Cleared" | "Temp" | "Unknown" | "Blocked"; means: string }[] = [
  { value: "cleared", label: "Cleared", means: "Fine to publish" },
  { value: "temp", label: "Temp", means: "A stand-in. Never publish it" },
  { value: "unknown", label: "Unknown", means: "Nobody has checked yet" },
  { value: "blocked", label: "Blocked", means: "Do not use it at all" },
];

export const rightsLabel = (rights: Rights) => RIGHTS.find(({ value }) => value === rights)?.label ?? "Unknown";

export const countText = (count: number, one = "file", many = `${one}s`): string => `${count.toLocaleString("en")} ${count === 1 ? one : many}`;

/** One undoable step, however many files it covers. A shared note is added to what a file already says. */
export function setRights(store: Store, ids: readonly string[], rights: Rights, note = ""): void {
  const words = note.trim();
  store.change(`Mark ${countText(ids.length)} ${rightsLabel(rights).toLowerCase()}`, (tx) => {
    for (const id of ids) {
      const old = store.get("asset", id)?.data.rightsNote ?? "";
      const rightsNote = !words || old.includes(words) ? undefined : [old, words].filter(Boolean).join("\n");
      tx.patch("asset", id, { rights, ...(rightsNote !== undefined && { rightsNote }) });
    }
  });
}

/** What makes two files the same decision: one batch, one kind, one note apart from its numbers. */
const batchOf = ({ projectId, data }: Asset): string =>
  [data.media, data.origin, data.rights, projectId, data.tags[0], data.rightsNote?.replace(/\d+/g, "#")].join("|");

/** The files in `among` that are the same decision as the ones selected, and not selected yet. */
export function moreLike(selected: ReadonlySet<string>, among: readonly Asset[]): string[] {
  const batches = new Set(among.filter(({ id }) => selected.has(id)).map(batchOf));
  return among.filter((asset) => !selected.has(asset.id) && batches.has(batchOf(asset))).map(({ id }) => id);
}
