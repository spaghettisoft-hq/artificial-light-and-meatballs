import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectFilm } from "../player/project/project-film";
import type { DataOf, Section } from "../protocol";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { cutsOf, cutToOpen, makeCut } from "./actions";
import { levelsOf, litFrame } from "./fade";
import { Desk } from "./desk";
import { trimToLength } from "./edit/moves";
import { Opening } from "./Opening";

// Pictures can't be read here. The browser test does that.
vi.mock("./fade", async (original) => ({ ...(await original<typeof import("./fade")>()), levelsOf: vi.fn(async () => [0, 20, 60, 120, 130, 125]) }));

let store: Store;
let studio: FakeStudio;
let film: ProjectFilm;

const video = (over: Partial<DataOf<"asset">>): DataOf<"asset"> => ({
  sha256: "v", name: "take.mp4", mime: "video/mp4", bytes: 1, media: "video", frames: 48, fps: 24, rights: "cleared", origin: "import", silentOnly: false, workspace: "studio", tags: [], derived: { poster: "face" }, ...over,
});
const clip = (assetId: string): Section => ({ id: `s-${assetId}`, type: "clip", assetId, in: 0, frames: 48, fit: "cover", muted: true });
/** A cut that somebody else brought in, as an import does. */
async function bring(id: string, number: number, assetId: string): Promise<void> {
  const mix = { tracks: [], scores: [], duckDb: -12, targetLufs: -14 };
  const data = { name: `Import ${number}`, number, status: "draft", sections: [clip(assetId)], mix, format: { width: 1920, height: 1080, fps: 24 }, basis: {} };
  await studio.write({ label: "Import", ops: [{ op: "create", kind: "cut", id, projectId: PROJECT, data }] });
  await vi.waitFor(() => expect(store.get("cut", id)).toBeDefined());
}
const opened = () => cutToOpen(store, PROJECT, cutsOf(store, PROJECT))?.id;

beforeEach(async () => {
  localStorage.clear();
  ({ store, studio } = await openFilm([{ id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "It is not ready.", advance: { type: "frames", frames: 48 } }] }]));
  film = new ProjectFilm(store, PROJECT);
  const assets = { film: video({}), audition: video({ rights: "temp" }) };
  await studio.write({ label: "Files", ops: Object.entries(assets).map(([id, data]) => ({ op: "create" as const, kind: "asset", id, projectId: null, data })) });
});
afterEach(async () => {
  cleanup();
  film.dispose();
  await settled(store);
  store.close();
});

describe("the cut a room opens on", () => {
  it("is the film and not a try-out, until he has worked on one or made one the main cut", async () => {
    await bring("film-cut", 9, "film");
    await bring("audition-cut", 10, "audition");
    expect(opened()).toBe("film-cut");
    store.change("Change a title", (tx) => tx.patch("cut", "audition-cut", { name: "Louder" }));
    await settled(store);
    expect(opened()).toBe("audition-cut");
    store.change("Choose the main cut", (tx) => tx.patch("project", PROJECT, { mainCutId: "film-cut" }));
    expect(opened()).toBe("film-cut");
  });

  it("is the one he edited last, though a render of it came later", async () => {
    await bring("film-cut", 9, "film");
    await bring("audition-cut", 10, "audition");
    const desk = new Desk(store, film, vi.fn());
    for (const id of ["audition-cut", "film-cut"]) {
      desk.show(id);
      desk.change("Trim a shot", (edit) => trimToLength(edit, id === "film-cut" ? "s-film" : "s-audition", "tail", 30));
      await settled(store);
    }
    await studio.write({ label: "Rendered", ops: [{ op: "patch", id: "film-cut", baseRev: 2, patch: { status: "ready" } }] }, { type: "system", name: "Worker" });
    await vi.waitFor(() => expect(store.get("cut", "film-cut")?.data.status).toBe("ready"));
    expect(opened()).toBe("film-cut");
  });

  it("is a try-out when there is nothing else", async () => {
    await bring("audition-cut", 10, "audition");
    expect(opened()).toBe("audition-cut");
  });
});

describe("the first picture", () => {
  const show = (id: string) => {
    const desk = new Desk(store, film, vi.fn());
    desk.show(id);
    const preview = vi.spyOn(film.player, "preview");
    const { container } = render(<StoreProvider store={store}><Opening desk={desk} cutId={id} /></StoreProvider>);
    return { isOver: () => container.querySelector(".cut-opening") !== null, preview, desk };
  };

  it("is the first one that is all there, until the playhead moves", async () => {
    const shown = vi.fn();
    await bring("film-cut", 9, "film");
    vi.spyOn(film.player, "preview").mockReturnValue({ show: shown, dispose: vi.fn() });
    const { isOver } = show("film-cut");
    // The picture is asked for a moment after its place is on the page.
    await vi.waitFor(() => expect(shown).toHaveBeenLastCalledWith(24));
    expect(isOver()).toBe(true);
    act(() => film.player.seek(5));
    expect(isOver()).toBe(false);
    act(() => film.player.seek(0));
    expect(isOver()).toBe(false);
  });

  it("makes room as soon as he takes hold of the first shot", async () => {
    await bring("film-cut", 9, "film");
    vi.spyOn(film.player, "preview").mockReturnValue({ show: vi.fn(), dispose: vi.fn() });
    const { isOver, desk } = show("film-cut");
    await vi.waitFor(() => expect(isOver()).toBe(true));
    // He trims the start, so the playhead stays where it is.
    act(() => desk.preview((edit) => trimToLength(edit, "s-film", "head", 40)));
    expect(isOver()).toBe(false);
  });

  it("is the film itself when that isn't black, or a card", async () => {
    vi.mocked(levelsOf).mockResolvedValueOnce([90, 100, 110, 120, 130, 125]);
    await bring("film-cut", 9, "film");
    for (const id of ["film-cut", makeCut(store, film) ?? ""]) {
      const { isOver } = show(id);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(isOver()).toBe(false);
      cleanup();
    }
  });

  it("comes where the fade is over, however slow it is", () => {
    const facts = { frames: 240, fps: 24 };
    const rising = [0, 10, 25, 40, 60, 80, 90, 95, 100, 98, 99, 97, 100, 96, 100, 99, 98, 100, 97, 99];
    expect(litFrame(rising, facts)).toBe(60);
    expect(litFrame(rising.map((level) => level + 30), facts)).toBe(0);
    expect(litFrame(rising.map(() => 3), facts)).toBe(0);
    // A dark film with one bright thing ten seconds later.
    expect(litFrame([0, 30, 34, 33, ...Array.from({ length: 16 }, () => 32), 250], { frames: 252, fps: 24 })).toBe(12);
    expect(litFrame([], facts)).toBe(0);
  });
});
