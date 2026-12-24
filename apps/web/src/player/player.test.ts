import { afterEach, expect, it, vi } from "vitest";
import { buildFilm, clickAt, clicksOf, type Entity, type Film } from "../film";
import type { DataOf } from "../protocol";
import { FilmPlayer } from "./player";

const by = { type: "owner", name: "Director" } as const;
const entity = <K extends Entity["kind"]>(kind: K, id: string, data: DataOf<K>): Entity =>
  // The kind and its data are paired by the type parameter.
  ({ id, kind, projectId: "p", rev: 1, data, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: by }) as Entity;
/** Three slides. */
const talk = (title: string): Film =>
  buildFilm([
    entity("project", "p", { type: "presentation", title, stage: "writing", workspace: "studio", fps: 24, aspect: "16:9", archived: false }),
    entity("scene", "s", { order: "a0", title: "", status: "open", action: "", sound: "" }),
    ...["a", "b", "c"].map((id, at) => entity("beat", id, { sceneId: "s", order: `a${at}V`, line: `Slide ${id}.`, action: "", advance: { type: "cue" }, gapFrames: 0, alternates: [] })),
  ]);

let player: FilmPlayer;
afterEach(() => {
  player.dispose();
  vi.restoreAllMocks();
});

it("stays on a slide that is over when the film changes before the screen does", () => {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  player = new FilmPlayer();
  const film = talk("Slowly");
  player.setFilm(film);
  const slide = () => clickAt(clicksOf(film), player.frame);
  player.playFrom(clicksOf(film)[1]?.at ?? 0, 0);
  expect(slide()).toBe(1);
  // It ended a while ago, and a busy browser hasn't come round to it.
  now += 5000;
  player.setFilm(talk("Slowly, again"));
  expect(slide()).toBe(1);
  now += 5000;
  player.setFilm(talk("Slowly, once more"));
  expect(slide()).toBe(1);
});
