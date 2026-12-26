import { expect, vi } from "vitest";
import { type DataOf, newId } from "../protocol";
import { Api, Store } from "../store";
import { FakeStudio } from "./studio";

export const PROJECT = "p1";

export type SceneSketch = Partial<DataOf<"scene">> & { id: string; beats?: (Partial<DataOf<"beat">> & { id: string })[] };

/** A store that holds one film, connected to a studio in memory. */
export async function openFilm(scenes: readonly SceneSketch[], project: Partial<DataOf<"project">> = {}): Promise<{ store: Store; studio: FakeStudio; reload: () => Promise<Store> }> {
  const studio = new FakeStudio();
  const film = { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false, ...project };
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "project", id: PROJECT, projectId: null, data: film },
      ...scenes.flatMap(({ id, beats = [], ...scene }, index) => [
        { op: "create" as const, kind: "scene", id, projectId: PROJECT, data: { order: `a${index}`, title: "", status: "open", action: "", sound: "", ...scene } },
        ...beats.map(({ id: beatId, ...beat }, at) => ({
          op: "create" as const,
          kind: "beat",
          id: beatId,
          projectId: PROJECT,
          data: { sceneId: id, order: `a${at}`, line: "", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], ...beat },
        })),
      ]),
    ],
  });
  const database = `film-${newId()}`;
  const open = () => Store.open({ database, api: new Api(studio.fetch), pauseMs: 20 });
  const store = await open();
  store.start();
  await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true), { interval: 5 });
  /** The same device after the page was closed. */
  const reload = async () => {
    const next = await open();
    next.start();
    return next;
  };
  return { store, studio, reload };
}

/** A device that has never had the film. What is in it stays away until `arrive`, and only live events come meanwhile. */
export async function openCold(studio: FakeStudio): Promise<{ store: Store; arrive: () => void }> {
  let arrive = (): void => undefined;
  const arrival = new Promise<void>((resolve) => (arrive = resolve));
  const fetch: FakeStudio["fetch"] = async (path, init) => {
    if (new URL(path, "http://studio.test").searchParams.has("project")) await arrival;
    return studio.fetch(path, init);
  };
  const store = await Store.open({ database: `cold-${newId()}`, api: new Api(fetch), pauseMs: 20 });
  store.start();
  await vi.waitFor(() => expect([store.status, store.get("project", PROJECT)?.id, store.hasProject(PROJECT)]).toEqual(["live", PROJECT, false]), { interval: 5 });
  return { store, arrive };
}

/** Resolves when every change so far has its answer. */
export async function settled(store: Store): Promise<void> {
  while (store.waitingCount > 0) await new Promise((resolve) => setTimeout(resolve, 2));
}
