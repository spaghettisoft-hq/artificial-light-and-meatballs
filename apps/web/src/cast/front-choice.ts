import type { DataOf } from "../protocol";
import { keepLocal, readLocal } from "../store/local";
import { picturesIn, viewsOf } from "./sheet";

const keyOf = (id: string, lookId: string | undefined): string => `alm.cast.front.${id}.${lookId ?? "first"}`;

/** The newest front he has decided about, on this device. Ids go up with time. */
export const decidedFront = (id: string, lookId: string | undefined): string => readLocal(keyOf(id, lookId)) ?? "";

/** He looked at every version there is so far, and stays with who they are. */
export const decideVersions = (id: string, newest: string): void => void keepLocal(keyOf(id, undefined), newest);

/** He chose. `data` is the person in that look, and every front that is there by now is no question any more. */
export function decideFront(id: string, lookId: string | undefined, data: DataOf<"character">): void {
  const front = viewsOf(data).find(({ place }) => place === "front");
  const newest = front && picturesIn(front).toSorted().at(-1);
  if (newest) keepLocal(keyOf(id, lookId), newest);
}
