import { useEffect, useState } from "react";
import { TEXTS, type TextSlot } from "../player/cards/design";
import { type Store, useStore } from "../store";
import { Button } from "../ui";
import { unreadIn } from "./lay-out";
import { unreadLine } from "./names";
import { readVersion } from "./version";
import { editVersion, type Made, readably } from "./versions";

/** Lines in one size that nobody can read there. */
type Found = { cutId: string; slots: readonly TextSlot[] };

export async function findUnread(store: Store, cutIds: readonly string[]): Promise<Found[]> {
  const found = await Promise.all(
    cutIds.map(async (cutId) => {
      const cut = store.get("cut", cutId);
      const version = cut && readVersion(cut.data);
      return { cutId, slots: version ? await unreadIn(store, version) : [] };
    }),
  );
  return found.filter(({ slots }) => slots.length > 0);
}

/** Looks at every picture that is going out. Again when one of them changes. Nothing while it looks. */
export function useUnread(wanted: readonly Made[]): readonly Found[] | undefined {
  const store = useStore();
  const [answer, setAnswer] = useState<{ key: string; found: readonly Found[] }>();
  const key = JSON.stringify(wanted.map(({ cut, version }) => [cut.id, version]));
  const ids = wanted.map(({ cut }) => cut.id).join();
  useEffect(() => {
    let isHere = true;
    void findUnread(store, ids.split(",")).then((found) => isHere && setAnswer({ key, found }));
    return () => {
      isHere = false;
    };
  }, [store, ids, key]);
  return answer?.key === key ? answer.found : undefined;
}

/** Says it before a file goes out, with the one press that puts it right. */
export function Unread({ found }: { found: readonly Found[] }) {
  const store = useStore();
  const slots = TEXTS.filter((slot) => found.some((each) => each.slots.includes(slot)));
  const isHis = found.some(({ cutId, slots: own }) => {
    const cut = store.get("cut", cutId);
    const inks = cut && readVersion(cut.data)?.inks;
    return own.some((slot) => inks?.[slot]);
  });
  return (
    <div className="export-rights" role="status">
      <p>{unreadLine(slots)}</p>
      {isHis ? <Button onClick={() => found.forEach(({ cutId, slots: own }) => editVersion(store, cutId, readably(own), "Use a color that reads"))}>Use a color that reads</Button> : <p>Move it, or try other colors.</p>}
    </div>
  );
}
