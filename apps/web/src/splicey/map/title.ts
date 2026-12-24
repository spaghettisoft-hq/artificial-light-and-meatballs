import { productAt } from "../../products/products";
import { pages, roomIn } from "../../shell/rooms";
import type { Place } from "../../shell/router";
import type { Store } from "../../store";
import { scenesOf } from "../../story/read";
import { numberOf } from "./facts";

const FILM = { commercial: "film", presentation: "talk", meme: "meme", image: "picture" } as const;

/** What the page is, in one sentence. */
export function titleOf(store: Store, place: Place): string {
  if (place.kind === "project") {
    const project = store.get("project", place.id);
    if (!project) return "A project that isn’t here.";
    const { type, title } = project.data;
    const workspace = productAt(store, project.data.productId ?? project.data.brandId)?.name;
    const room = roomIn(type, place.room)?.label ?? "Idea";
    const of = `${room} of the ${FILM[type]} “${title || "Untitled"}”${workspace ? `, for the workspace ${workspace}` : ""}`;
    const { card, scene: at, open, view } = place.at;
    const scene = store.get("scene", card ?? at);
    const number = scene?.projectId === place.id ? numberOf(store, scene) : 0;
    const count = scenesOf(store, place.id).length;
    if (card && number) return `${of}: the card of scene ${number} of ${count}, large, to go through them one by one.`;
    if (open && number) return `${of}: scene ${number} of ${count} is open${open === "scene" ? "" : `, with its ${open}`}.`;
    return `${of}${view ? `, shown as ${view}` : ""}. It has ${count} ${count === 1 ? "scene" : "scenes"}.`;
  }
  const page = pages.find(({ id }) => id === place.page);
  const item = "item" in place ? place.item : undefined;
  if (!item) return page?.id === "home" ? "Home, where a new idea is written down." : `The page ${page?.label ?? place.page}.`;
  const who = store.get("character", item) ?? store.get("set", item);
  if (who) return `The page of ${who.data.name || "somebody without a name"} in the studio’s ${page?.label.toLowerCase() ?? "cast"}.`;
  const workspace = productAt(store, item);
  if (workspace) return `The workspace ${workspace.name}: its films, and the kit they are made from.`;
  const campaign = store.get("campaign", item);
  return campaign ? `The campaign ${campaign.data.name}.` : `Something on the page ${page?.label ?? place.page}.`;
}
