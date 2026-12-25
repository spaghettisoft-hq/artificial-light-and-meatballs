import { here } from "../shell/router";
import type { Reader } from "../store/reader";

/** What Splicey is told instead. He is a model outside, and nothing of the Private workspace leaves this computer. */
export const STAYS = "The director is in their Private workspace, and nothing there leaves this computer. You can’t see that page or use anything on it.";

/** What lives in a film. The rest says for itself where it belongs. */
const IN_A_FILM = ["scene", "beat", "shot", "take", "cut", "set", "character", "note"] as const;

/** Whether this belongs to the Private workspace: a film or anything in one, a kit, a file, or a film made with such a kit. */
export function isPrivate(store: Reader, id: string | undefined): boolean {
  if (id === undefined) return false;
  const film = store.get("project", id)?.data;
  if (film) return film.workspace === "private" || [film.brandId, film.productId, film.campaignId].some((other) => isPrivate(store, other));
  const kit = store.get("brand", id)?.data;
  if (kit) return kit.workspace === "private" || (kit.productId !== id && isPrivate(store, kit.productId));
  const file = store.get("asset", id);
  if (file) return file.data.workspace === "private" || isPrivate(store, file.projectId ?? undefined);
  const campaign = store.get("campaign", id)?.data;
  if (campaign) return isPrivate(store, campaign.productId);
  const home = IN_A_FILM.map((kind) => store.get(kind, id)?.projectId).find((projectId) => projectId !== undefined);
  return isPrivate(store, home ?? undefined);
}

/** Whether the director is looking at something of it right now. */
export function isPrivateHere(store: Reader): boolean {
  const place = here();
  if (place.kind === "project") return isPrivate(store, place.id);
  return "item" in place && isPrivate(store, place.item);
}
