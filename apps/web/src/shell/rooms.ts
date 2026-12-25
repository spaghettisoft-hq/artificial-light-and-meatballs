import { type ComponentType, type LazyExoticComponent, lazy } from "react";
import type { DataOf } from "../protocol";
import { Clapperboard, House, Library, ListVideo, Package, SlidersHorizontal, Users, Warehouse } from "../ui/icons";
import type { Place, Spot } from "./router";

/*
 * What exists in the app. A room, page, player or crew that is not in this file is not shown
 * anywhere, so there are no dead links. To add yours, add one entry here.
 */

export type ProjectType = DataOf<"project">["type"];

type Loader<Props> = () => Promise<{ default: ComponentType<Props> }>;

/**
 * beside  the picture and strip lead, with the room in a column next to them
 * under   the picture is smaller and the room gets the width below the strip
 * lead    the room leads, with a small picture beside it, such as the script
 * alone   the room takes everything, such as a wall of frames
 * solo    the room is the whole project and shows its own picture, such as a poster or a meme, so there is no stage and no strip
 */
export type Layout = "beside" | "under" | "lead" | "alone" | "solo";

export type Room = {
  /** In the URL: /p/{id}/{room} */
  id: string;
  label: string;
  /** Which projects have it, in the order `rooms` lists them. */
  for: readonly ProjectType[];
  layout: Layout | ((at: Spot) => Layout);
  /** The stage plays the cut in the address here. Everywhere else it plays the live film. */
  cuts?: true;
  /** He does the talking here, so nobody makes scratch voices meanwhile. */
  spoken?: true;
  load: Loader<{ projectId: string }>;
};

export type Page = {
  id: string;
  label: string;
  icon: ComponentType;
  load: Loader<object>;
  /** The page whose place on the rail it shares. The library leads to the cast and the sets. */
  under?: string;
  /** He opens it once in a while, so it is in the menu at the end of the rail. */
  isAside?: true;
};

/** In the order a film is made. Review comes last. */
export const rooms: readonly Room[] = [
  {
    id: "write",
    label: "Write",
    for: ["commercial", "presentation"],
    layout: ({ view }) => (view === "pitches" || view === "idea" ? "alone" : "lead"),
    load: () => import("../script/WriteRoom"),
  },
  {
    id: "board",
    label: "Storyboard",
    for: ["commercial", "presentation"],
    layout: ({ open }) => (open ? "beside" : "alone"),
    load: () => import("../board/BoardRoom"),
  },
  { id: "meme", label: "Meme", for: ["meme"], layout: "solo", load: () => import("../memes/MemeRoom") },
  { id: "production", label: "Production", for: ["commercial"], layout: "beside", load: () => import("../production/ProductionRoom") },
  { id: "cut", label: "Cut", for: ["commercial"], layout: "beside", cuts: true, load: () => import("../cut/CutRoom") },
  { id: "rehearse", label: "Rehearse", for: ["presentation"], layout: "alone", spoken: true, load: () => import("../presentations/RehearseRoom") },
  { id: "image", label: "Image", for: ["image"], layout: "solo", load: () => import("../images/ImageRoom") },
  { id: "review", label: "Review", for: ["commercial", "presentation"], layout: "beside", cuts: true, load: () => import("../review/ReviewRoom") },
];

/** The rail, and what is under it. */
export const pages: readonly Page[] = [
  { id: "home", label: "Home", icon: House, load: () => import("../home/Home") },
  { id: "projects", label: "Projects", icon: Clapperboard, load: () => import("../projects/Projects") },
  { id: "library", label: "Library", icon: Library, load: () => import("../library/Library") },
  { id: "cast", label: "Cast", icon: Users, load: () => import("../cast/Cast"), under: "library" },
  { id: "sets", label: "Sets", icon: Warehouse, load: () => import("../cast/Sets"), under: "library" },
  { id: "products", label: "Workspaces", icon: Package, load: () => import("../products/ProductPage"), under: "projects" },
  { id: "queue", label: "Queue", icon: ListVideo, load: () => import("../production/queue/Queue") },
  { id: "settings", label: "Settings", icon: SlidersHorizontal, load: () => import("../settings/Settings"), isAside: true },
];

/** The first run, at /welcome. It has the window for itself, so it is no page of the rail. */
export const welcome: Loader<object> = () => import("../onboarding/Welcome");

export const isWelcome = (place: Place): boolean => place.kind === "page" && place.page === "welcome";

/**
 * The player and the film strip. Both stay mounted while the director moves between rooms, so a room
 * change never loses the frame.
 */
export const film: { Stage: Loader<{ projectId: string }>; Strip: Loader<{ projectId: string }> } = {
  Stage: () => import("../player/project/ProjectStage"),
  Strip: () => import("../player/project/ProjectStrip"),
};

/** What fills the crew panel. The panel and its button appear when this is set. */
export const crew: Loader<{ projectId: string | null }> | null = () => import("../crew/Crew");

const components = new Map<unknown, unknown>();

/**
 * Fetches a room's code ahead of time. A room that is ready opens in the same frame. One that has
 * to suspend waits at least 300 ms, because React holds back a fallback it has just shown.
 */
export async function preload<Props>(load: Loader<Props>): Promise<void> {
  const { default: component } = await load();
  if (!components.has(load)) components.set(load, component);
}

/**
 * Everything the first screen is made of. What comes after the first paint is held back 300 ms by React,
 * however fast it was, so the code of a film's room, its picture and its strip is here before that.
 */
export async function preloadPlace(place: Place): Promise<void> {
  const page = place.kind === "page" ? pages.find(({ id }) => id === place.page) : undefined;
  const room = place.kind === "project" ? (rooms.find(({ id }) => id === place.room) ?? rooms[0]) : undefined;
  if (isWelcome(place)) await Promise.allSettled([preload(welcome), ...filmCode()]);
  // A file that doesn't come is for the room itself to say.
  await Promise.allSettled([page && preload(page.load), ...(room ? [preload(room.load), ...filmCode()] : [])]);
}

/** Every page and room, for when nothing else is happening. The next one then opens in one frame. */
export async function preloadAll(): Promise<void> {
  await Promise.allSettled([...pages.map((each) => preload(each.load)), ...rooms.map((each) => preload(each.load)), ...filmCode()]);
}

const filmCode = (): Promise<void>[] => (film ? [preload(film.Stage), preload(film.Strip)] : []);

/** One component per loader, so a room does not remount when its parent renders. */
export function lazily<Props>(load: Loader<Props>): ComponentType<Props> | LazyExoticComponent<ComponentType<Props>> {
  const known = components.get(load);
  // The map pairs each loader with the component made from it.
  if (known) return known as ComponentType<Props>;
  const component = lazy(load);
  components.set(load, component);
  return component;
}

export const roomsFor = (type: ProjectType, from: readonly Room[] = rooms): readonly Room[] =>
  from.filter((room) => room.for.includes(type));

/** The room in the URL if this project has it, or the project's first room. */
export function roomIn(type: ProjectType, id: string | null, from: readonly Room[] = rooms): Room | null {
  const available = roomsFor(type, from);
  return available.find((room) => room.id === id) ?? available[0] ?? null;
}
