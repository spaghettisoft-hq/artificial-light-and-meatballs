import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changedScenes, changedScore, type Film } from "../../film";
import type { DataOf, Entity, Kind } from "../../protocol";
import { go, here } from "../../shell/router";
import { type Store, StoreProvider } from "../../store";
import { FilmPlayer } from "../player";
import { ProjectFilm } from "./project-film";
import { frameFor } from "./use-place-in-film";
import ProjectStage from "./ProjectStage";
import { useSpokenLine } from "../../script/spoken";

/** Just enough of the store: lists that change, and a way to hear about it. */
class FakeStore {
  readonly said: string[] = [];
  readonly changes: string[] = [];
  private entities: Entity[] = [];
  private lists = new Map<string, Entity[]>();
  private readonly listeners = new Set<() => void>();

  put(entities: Entity[]): void {
    this.entities = entities;
    this.lists.clear();
    for (const listener of [...this.listeners]) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  get = (kind: Kind, id: string | undefined): Entity | undefined =>
    this.entities.find((one) => one.kind === kind && one.id === id);
  list = (kind: Kind): Entity[] => {
    const known = this.lists.get(kind) ?? this.entities.filter((one) => one.kind === kind);
    this.lists.set(kind, known);
    return known;
  };
  /** Whether all of the film is on this device. */
  isWhole = true;
  hasProject = (): boolean => this.isWhole;
  say = (words: string): void => void this.said.push(words);
  change = (label: string): void => void this.changes.push(label);
}

function entity<K extends Kind>(kind: K, id: string, data: Partial<DataOf<K>>): Entity {
  const by = { type: "owner", name: "Director" } as const;
  const envelope = { rev: 1, deleted: false, updatedAt: "", updatedBy: by, projectId: "p" };
  return { ...envelope, id, kind, data } as unknown as Entity;
}

const beat = (id: string, sceneId: string, frames: number, gapFrames = 0): Entity =>
  entity("beat", id, { sceneId, order: id, line: id, action: "", gapFrames, advance: { type: "frames", frames }, alternates: [] });
const scene = (id: string, status: "open" | "approved" = "open"): Entity =>
  entity("scene", id, { order: id, title: id, status, action: "", sound: "" });
const board = [
  entity("project", "p", { title: "P", fps: 24, aspect: "16:9" }),
  scene("s1"),
  scene("s2", "approved"),
  beat("b1", "s1", 24),
  beat("b2", "s1", 24, 12),
  beat("b3", "s2", 24),
];

let fake: FakeStore;
let store: Store;
beforeEach(() => {
  fake = new FakeStore();
  // The film only reads lists and listens, which this does.
  store = fake as unknown as Store;
  fake.put(board);
});

describe("one project's film", () => {
  it("clears the stage when the last scene is deleted", () => {
    const film = new ProjectFilm(store, "p");
    const host = document.createElement("div");
    film.player.attach(host);
    expect(host.querySelector("[data-front]")?.textContent).toContain("b1");
    fake.put(board.slice(0, 1));
    expect(film.player.getState().film?.frames).toBe(0);
    expect(host.querySelector("[data-front]")).toBeNull();
    fake.put(board);
    expect(host.querySelector("[data-front]")?.textContent).toContain("b1");
    film.dispose();
  });

  it("shows a pause while it is dragged and saves it once", () => {
    const film = new ProjectFilm(store, "p");
    const total = (): number | undefined => film.player.getState().film?.frames;
    film.setGap({ beatId: "b2", gapFrames: 30, done: false });
    expect([total(), fake.changes]).toEqual([102, []]);
    film.setGap({ beatId: "b2", gapFrames: 30, done: true });
    expect(fake.changes).toEqual(["Change a pause"]);
    film.setLength({ beatId: "b2", frames: 40, done: true });
    expect(fake.changes).toEqual(["Change a pause", "Change a line's length"]);
    film.dispose();
  });

  it("leaves an approved scene alone, and says why", () => {
    const film = new ProjectFilm(store, "p");
    film.setGap({ beatId: "b3", gapFrames: 30, done: false });
    film.setGap({ beatId: "b3", gapFrames: 30, done: true });
    expect(film.player.getState().film?.frames).toBe(84);
    expect(fake.changes).toEqual([]);
    expect(fake.said[0]).toContain("approved");
    film.dispose();
  });
});

describe("leaving a project", () => {
  it("goes silent at once, long before the player is let go", () => {
    const pause = vi.spyOn(FilmPlayer.prototype, "pause");
    const dispose = vi.spyOn(FilmPlayer.prototype, "dispose");
    const view = render(
      <StoreProvider store={store}>
        <ProjectStage projectId="p" />
      </StoreProvider>,
    );
    pause.mockClear();
    view.unmount();
    expect(pause).toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("the playhead and the URL", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    go("/");
  });

  it("goes on into a scene with no lines, instead of back to the last line", () => {
    // A project of its own, because a film stays open for a moment after its last screen has gone.
    const own = [...board, scene("s3")].map((each) => ({ ...each, projectId: "q", ...(each.kind === "project" && { id: "q" }) }) as Entity);
    fake.put(own);
    go("/p/q");
    let player: FilmPlayer | undefined;
    const attach = vi.spyOn(FilmPlayer.prototype, "attach").mockImplementation(function (this: FilmPlayer, ...args) {
      player = this;
      attach.mockRestore();
      return this.attach(...args);
    });
    render(
      <StoreProvider store={store}>
        <ProjectStage projectId="q" />
      </StoreProvider>,
    );
    const visit = (frame: number): void => {
      act(() => player?.seek(frame));
      act(() => void vi.advanceTimersByTime(1000));
    };
    visit(70);
    expect(here()).toMatchObject({ at: { scene: "s2", beat: "b3", f: 70 } });
    visit(100);
    expect(player?.frame).toBe(100);
    expect(here()).toMatchObject({ at: { scene: "s3", f: 100 } });
    expect(here()).not.toHaveProperty("at.beat");
  });
});

/** The script and the wall, which mark the line under the playhead. */
function Script() {
  const root = useRef<HTMLDivElement>(null);
  useSpokenLine(root, "r");
  return <div ref={root} />;
}

describe("a link to a scene of a film that isn't on this device yet", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    go("/");
  });

  it("goes to that scene once it is here, and not to the first", () => {
    const own = board.map((each) => ({ ...each, projectId: "r", ...(each.kind === "project" && { id: "r" }) }) as Entity);
    // The studio's own list has the first scene of it, and the rest is on its way.
    fake.isWhole = false;
    fake.put(own.filter(({ id }) => !["s2", "b3"].includes(id)));
    go("/p/r/rough-cut?scene=s2");
    render(
      <StoreProvider store={store}>
        <ProjectStage projectId="r" />
        <Script />
      </StoreProvider>,
    );
    act(() => void vi.advanceTimersByTime(2000));
    expect(here()).toMatchObject({ at: { scene: "s2" } });
    act(() => {
      fake.isWhole = true;
      fake.put(own);
    });
    act(() => void vi.advanceTimersByTime(2000));
    expect(here()).toMatchObject({ at: { scene: "s2", beat: "b3" } });
  });
});

describe("a place in the URL", () => {
  const film = {
    fps: 24,
    scenes: [{ id: "s1", at: 0, frames: 60 }, { id: "s2", at: 60, frames: 90 }],
    beats: [{ id: "b1", at: 0, frames: 24 }, { id: "b2", at: 36, frames: 24 }],
  } as unknown as Film;

  it("comes back to the exact frame", () => {
    expect(frameFor(film, { scene: "s2", f: 100 }, {}, { scene: "s1", beat: "b1", f: 0 })).toBe(100);
  });
  it("comes back to an exact frame however near it is to the start of a line", () => {
    const fresh = { scene: "s1", beat: "b1", f: 0 };
    expect(frameFor(film, { scene: "s2", f: 65 }, {}, fresh)).toBe(65);
    expect(frameFor(film, { scene: "s1", beat: "b2", f: 39 }, {}, fresh)).toBe(39);
  });
  it("goes to the start of a line or scene that was picked with no frame of its own", () => {
    const here = { scene: "s1", beat: "b1", f: 5 };
    expect(frameFor(film, { scene: "s1", beat: "b2", f: 5 }, here, here)).toBe(36);
    expect(frameFor(film, { scene: "s2", f: 5 }, { scene: "s1", f: 5 }, here)).toBe(60);
  });
  it("stays put when only something else changed", () => {
    const here = { scene: "s1", beat: "b1", f: 5 };
    expect(frameFor(film, here, here, here)).toBeUndefined();
  });
  it("does not go back to the start of a line because a room marked it as the current one", () => {
    // Scrubbed to frame 50, in the middle of b2. The script room writes the line down at once.
    const here = { scene: "s1", beat: "b2", f: 50 };
    expect(frameFor(film, { scene: "s1", beat: "b2", f: 5 }, { scene: "s1", beat: "b1", f: 5 }, here)).toBeUndefined();
  });
  it("does go back when the line itself is clicked", () => {
    const here = { scene: "s1", beat: "b2", f: 50 };
    expect(frameFor(film, { scene: "s1", beat: "b2", f: 36 }, here, here)).toBe(36);
  });
});

describe("cuts that differ only in the mix", () => {
  const flat = { gainDb: 0, muted: false, solo: false };
  const cut = {
    segments: [], overlays: [], duckDb: -10, activeScoreId: "one",
    scenes: [{ id: "s", at: 0, frames: 10 }],
    sounds: [{ trackId: "fx", assetId: "a", at: 0, frames: 10, in: 0, gainDb: 0 }],
    tracks: [{ id: "fx", role: "effects", name: "", ...flat }, { id: "dlg", role: "dialogue", name: "", ...flat }],
    scores: [{ id: "one", assetId: "m1" }, { id: "two", assetId: "m2" }],
  } as unknown as Film;

  it("marks a scene whose sound was muted, turned down or silenced by a solo", () => {
    const [fx, dialogue] = cut.tracks;
    if (!fx || !dialogue) throw new Error("no tracks");
    for (const tracks of [[{ ...fx, muted: true }, dialogue], [{ ...fx, gainDb: -6 }, dialogue], [fx, { ...dialogue, solo: true }]]) {
      expect(changedScenes(cut, { ...cut, tracks })[0]?.change).toBe("changed");
    }
  });
  it("says so when the music changed", () => {
    expect(changedScore(cut, cut)).toBe(false);
    expect(changedScore(cut, { ...cut, activeScoreId: "two" })).toBe(true);
    expect(changedScore(cut, { ...cut, duckDb: -4 })).toBe(true);
  });
});
