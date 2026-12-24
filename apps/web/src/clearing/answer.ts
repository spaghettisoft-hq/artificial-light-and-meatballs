import { editIn } from "../brands/versions";
import type { EntityOf } from "../protocol";
import type { Store } from "../store";

type Files = readonly EntityOf<"asset">[];
type People = readonly EntityOf<"character">[];

type Answer = {
  files?: Files;
  friends?: People;
  parodies?: People;
  /** The workspace whose cast these friends join. */
  joining?: EntityOf<"brand">;
  words: string;
};

/**
 * His word, written on the files and the people themselves, so no other film asks again. It is one step,
 * and Cmd+Z takes it back. An agent can't do this: the studio refuses.
 */
export function sayYes(store: Store, label: string, { files = [], friends = [], parodies = [], joining, words }: Answer): void {
  const note = `The director said on ${new Date().toISOString().slice(0, 10)}: ${words}`;
  store.change(label, (tx) => {
    for (const { id, data } of files) tx.patch("asset", id, { rights: "cleared", rightsNote: [data.rightsNote, note].filter(Boolean).join("\n") });
    for (const { id } of friends) tx.patch("character", id, { likeness: "consented" });
    for (const { id } of parodies) tx.patch("character", id, { likeness: "parodySigned" });
    if (joining) editIn(store, tx, joining, { castIds: [...(joining.data.castIds ?? []), ...friends.map(({ id }) => id)] });
  });
}
