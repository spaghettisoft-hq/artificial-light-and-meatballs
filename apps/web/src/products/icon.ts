import { type DataOf, newId } from "../protocol";
import { RequestError, settled, type Store, useSelect } from "../store";
import type { Product } from "./products";

/** The whole address of what he typed: "whistle.example" is https. Null when it can't be one. */
export function addressIn(text: string): string | null {
  const said = text.trim();
  if (!said || /\s/.test(said)) return null;
  const whole = /^https?:\/\//i.test(said) ? said : /^[a-z][a-z\d+.-]*:\/\//i.test(said) ? "" : `https://${said}`;
  if (!URL.canParse(whole)) return null;
  const { hostname, href } = new URL(whole);
  return hostname.includes(".") || hostname.startsWith("[") ? href : null;
}

/** Sends ALM to look for the product's icon. It is free. The one there is goes first, because ALM never replaces one. Undo brings it back. */
export async function sendForIcon(store: Store, brandId: string, url: string): Promise<void> {
  // So does a picture that is still on its way.
  store.uploads.clear({ to: "icon", id: brandId });
  const kit = store.get("brand", brandId);
  if (kit?.data.iconAssetId) takeIconAway(store, kit);
  // The studio has to know all of that before it looks.
  await settled(store, () => store.waitingCount === 0);
  try {
    await store.startJob({ id: newId(), type: "icon", projectId: null, input: { brandId, url } });
  } catch (error) {
    store.say(error instanceof RequestError && error.status < 500 ? error.message : "The studio is out of reach, so it didn’t look for the logo. Try again when it is back.");
  }
}

/** A picture of his own. It takes the place of the one there is. */
export function setOwnIcon(store: Store, brandId: string, file: File): void {
  const kit = store.get("brand", brandId);
  if (kit) void store.uploads.add([file], { projectId: null, silentOnly: false, goal: { to: "icon", id: brandId } });
}

export function takeIconAway(store: Store, { id, data }: Product["kit"]): void {
  store.uploads.clear({ to: "icon", id });
  store.change(`Take the logo off ${data.name}`, (tx) => tx.patch("brand", id, { iconAssetId: null }));
}

/** What the search is doing: looking, or why it found nothing. */
export type Search = { isLooking: boolean; problem?: string };

const lastSearch = (store: Store, versions: Product["versions"]): DataOf<"job"> | undefined =>
  store
    .list("job", null)
    .filter(({ data }) => data.type === "icon" && versions.some(({ id }) => id === data.input.brandId))
    .sort((a, b) => (a.id < b.id ? 1 : -1))[0]?.data;

export function useSearch({ versions, kit }: Product): Search {
  const status = useSelect((store) => lastSearch(store, versions)?.status);
  const error = useSelect((store) => lastSearch(store, versions)?.error);
  const isLooking = status === "queued" || status === "running";
  // One he set meanwhile answers it.
  return { isLooking, ...(status === "failed" && !kit.data.iconAssetId && { problem: error ?? "ALM found no logo there." }) };
}
