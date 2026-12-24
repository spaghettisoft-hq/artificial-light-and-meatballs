import { type DataOf, newId } from "../protocol";
import type { Store } from "../store";
import type { Recording } from "./read";

export type Alternate = DataOf<"beat">["alternates"][number];

const OWNER = { type: "owner", name: "Director" } as const;

/**
 * Every way to say a line, with the one in the script among them. The list keeps each one it has
 * ever held, so a pick never costs him the line he had or the reason he passed on another.
 */
export function waysToSay({ line, alternates }: Pick<DataOf<"beat">, "line" | "alternates">): { ways: Alternate[]; picked: number } {
  const picked = alternates.findIndex((each) => each.text === line);
  if (picked >= 0 || !line.trim()) return { ways: alternates, picked };
  return { ways: [{ id: "script", text: line, author: OWNER }, ...alternates], picked: 0 };
}

/** Puts a line in the script and keeps the one it replaces. */
export function sayInstead(store: Store, beatId: string, text: string): void {
  const beat = store.get("beat", beatId);
  if (!beat || beat.data.line === text || !text.trim()) return;
  store.change("Pick a line", (tx) => tx.patch("beat", beatId, swapLine(beat.data, text)));
}

/** A line in place of the one in the script, which stays on the list. */
export function swapLine(data: Pick<DataOf<"beat">, "line" | "alternates">, text: string): Pick<DataOf<"beat">, "line" | "alternates"> {
  const keep = withLine(data);
  const alternates = keep.some((each) => each.text === text) ? keep : [...keep, { id: newId(), text, author: OWNER }];
  return { line: text, alternates };
}

/** Puts a recording back with the words it says. The line it replaces stays on the list. */
export function putBack(store: Store, beatId: string, { assetId, line }: Recording): void {
  const beat = store.get("beat", beatId);
  if (!beat) return;
  store.change("Put a recording back", (tx) => tx.patch("beat", beatId, { ...swapLine(beat.data, line), voiceAssetId: assetId }));
}

/** Adds a line to choose from later. The script does not change. */
export function keepIdea(store: Store, beatId: string, text: string): void {
  const beat = store.get("beat", beatId);
  const idea = text.trim();
  if (!beat || !idea || beat.data.line === idea) return;
  const keep = withLine(beat.data);
  if (keep.some((each) => each.text === idea)) return;
  store.change("Add a line idea", (tx) => tx.patch("beat", beatId, { alternates: [...keep, { id: newId(), text: idea, author: OWNER }] }));
}

/** Why a line was passed on. An empty reason clears it. */
export function setReason(store: Store, beatId: string, alternateId: string, why: string): void {
  const beat = store.get("beat", beatId);
  if (!beat) return;
  if ((beat.data.alternates.find((each) => each.id === alternateId)?.why ?? "") === why.trim()) return;
  const id = alternateId === "script" ? newId() : alternateId;
  const list = withLine(beat.data, id);
  const alternates = list.map(({ why: _, ...each }, index) => {
    const reason = each.id === id ? why.trim() : list[index]?.why;
    return reason ? { ...each, why: reason } : each;
  });
  store.change("Say why", (tx) => tx.patch("beat", beatId, { alternates }));
}

export function dropAlternate(store: Store, beatId: string, alternateId: string): void {
  const beat = store.get("beat", beatId);
  if (!beat) return;
  const alternates = beat.data.alternates.filter((each) => each.id !== alternateId);
  store.change("Delete a line idea", (tx) => tx.patch("beat", beatId, { alternates }));
}

function withLine({ line, alternates }: Pick<DataOf<"beat">, "line" | "alternates">, id: string = newId()): Alternate[] {
  if (!line.trim() || alternates.some((each) => each.text === line)) return alternates;
  return [{ id, text: line, author: OWNER }, ...alternates];
}
