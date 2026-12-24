import { File as NodeFile } from "node:buffer";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeFiles, whenSent } from "../artboard/files";
import { useTyped } from "../artboard/use-typed";
import { bookingFor } from "../production/booking";
import { type DataOf, type EditableKind, newId } from "../protocol";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { askForPicture, makingIn } from "./new-picture";
import { optionsFrom } from "./options";
import { sizeNamed } from "./sizes";
import { setRights } from "../library/rights";
import { useRightsCheck } from "./Export";
import { facesOf } from "./faces";
import { bringToKit } from "../brands/bring-to-kit";
import { bringIn } from "./bring-in";
import { leaveNote } from "../review/actions";
import { useNoting } from "./noting";
import { useKit } from "./use-kit";
import { useComingPicture, useSwapPicture } from "./use-swap-picture";
import { useAddPicture, useStartPicture } from "./use-picture";
import { readVersion, type Version, writeVersion } from "./version";
import { addSizes, addVersion, editVersion, notesOn, removeSize, shownFor, sizesIn, versionsIn, wordsNow, writeWords } from "./versions";
import { wordsFrom } from "./words";

/* What must not get lost on the way: his words, his picture, his choice of brand, and his money. */

const PROJECT = "0191e5a0-0000-7000-8000-000000000001";
let studio: FakeStudio;
let store: Store;
let database: string;

const open = async (fetch: typeof studio.fetch = studio.fetch) => {
  store = await Store.open({ database, api: new Api(fetch), pauseMs: 1 });
  store.start();
};
beforeEach(async () => {
  localStorage.clear();
  studio = new FakeStudio();
  database = newId();
  await open();
  store.change("Begin", (tx) => tx.create("project", { id: PROJECT, projectId: null, data: { type: "image", title: "Supper", stage: "idea", workspace: "studio", fps: 24, aspect: "1:1", archived: false } }));
  await vi.waitFor(() => expect(store.waitingCount).toBe(0));
});
afterEach(() => store.close());

const wrapper = ({ children }: { children: ReactNode }) => <StoreProvider store={store}>{children}</StoreProvider>;
const add = async <K extends EditableKind | "job">(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT) => {
  await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] });
  await vi.waitFor(() => expect(store.get(kind, id)).toBeTruthy());
};
const design = (): Version => {
  const [first] = optionsFrom({ words: wordsFrom("Supper"), marks: [], faces: [], size: sizeNamed("square") });
  if (!first) throw new Error("No options");
  return first;
};
const wordsOf = (id: string) => {
  const cut = studio.entities.get(id);
  return cut?.kind === "cut" ? readVersion(cut.data)?.words : undefined;
};
async function version(): Promise<string> {
  const id = addVersion(store, PROJECT, design());
  await vi.waitFor(() => expect(studio.entities.get(id)).toBeTruthy());
  return id;
}
// jsdom's File cannot be copied into IndexedDB. Node's can, as in a browser.
const picture = (name = "a.png") => new NodeFile([newId()], name, { type: "image/png" }) as unknown as File;

const KIT: DataOf<"brand"> = { name: "Al Dente", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
const image = (sha256: string): DataOf<"asset"> => ({ sha256, name: sha256, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} });

describe("words he is typing", () => {
  const typing = (id: string) => renderHook(() => useTyped(id, (typed) => writeWords(store, id, typed), (slot) => wordsNow(store, id)?.[slot]), { wrapper });
  const deleteElsewhere = async (id: string) => {
    await studio.write({ label: "Delete", ops: [{ op: "delete", id, baseRev: studio.entities.get(id)?.rev ?? 1 }] });
  };

  it("are asked about, and not dropped, when somebody deletes the picture under him", async () => {
    const id = await version();
    const hook = typing(id);
    act(() => hook.result.current.type("title", "Late sup", "Supper"));
    await deleteElsewhere(id);
    await vi.waitFor(() => expect(store.replica.serverCopy(id)?.deleted).toBe(true));
    // It stays under his caret.
    expect(store.get("cut", id)).toBeTruthy();
    act(() => hook.result.current.type("title", "Late supper", "Supper"));
    act(() => hook.result.current.finish());
    await vi.waitFor(() => expect(store.lostEdits()).toHaveLength(1));
    const [lost] = store.lostEdits();
    expect(lost).toMatchObject({ why: "deleted" });
    // Only words. Not the colors and measurements around them.
    expect(lost?.words).toEqual(["Late supper"]);
  });

  it("stay on this device when the picture is gone, and come back with it", async () => {
    const id = await version();
    const hook = typing(id);
    act(() => hook.result.current.type("title", "Late supper", "Supper"));
    act(() => void store.change("Delete", (tx) => tx.delete(id)));
    act(() => hook.result.current.finish());
    hook.unmount();
    act(() => void store.undo());
    await vi.waitFor(() => expect(store.get("cut", id)).toBeTruthy());
    typing(id);
    await vi.waitFor(() => expect(wordsOf(id)?.title).toBe("Late supper"));
  });
});

describe("words of somebody else on the line he is in", () => {
  const TITLE = { title: { words: "Late supper", base: "Supper" } };
  const theirs = async (id: string, title: string) => {
    editVersion(store, id, (now) => ({ ...now, words: { ...now.words, title } }), "Theirs");
    await vi.waitFor(() => expect(wordsOf(id)?.title).toBe(title));
  };

  it("give way to his, and he hears about it", async () => {
    const id = await version();
    await theirs(id, "Brunch");
    const said = vi.spyOn(store, "say");
    // What a crash left behind goes the same way, however much later he opens it.
    expect(writeWords(store, id, TITLE)).toBe(true);
    await vi.waitFor(() => expect(wordsOf(id)?.title).toBe("Late supper"));
    expect(said).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Your “Late supper” replaced “Brunch”"));
    act(() => void store.undo());
    await vi.waitFor(() => expect(wordsOf(id)?.title).toBe("Brunch"));
  });

  it("are no news when they are on another line, or the same", async () => {
    const id = await version();
    editVersion(store, id, (now) => ({ ...now, words: { ...now.words, line: "At eight" } }), "Theirs");
    const said = vi.spyOn(store, "say");
    writeWords(store, id, TITLE);
    writeWords(store, id, TITLE);
    expect(said).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(wordsOf(id)).toMatchObject({ title: "Late supper", line: "At eight" }));
  });
});

describe("two devices at the same moment", () => {
  /** The other device changes it, and this one has not heard. Then this one does. */
  async function both(theirs: (now: Version) => Version, mine: (now: Version) => Version, from = design()) {
    const id = addVersion(store, PROJECT, from);
    await vi.waitFor(() => expect(studio.entities.get(id)).toBeTruthy());
    const cut = studio.entities.get(id);
    const old = cut?.kind === "cut" ? readVersion(cut.data) : undefined;
    if (!cut || !old) throw new Error("No version.");
    const said = vi.spyOn(store, "say");
    await studio.write({ label: "Theirs", ops: [{ op: "patch", id, baseRev: cut.rev, patch: writeVersion(theirs(old)) }] });
    editVersion(store, id, mine, "Mine");
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    expect(store.lostEdits()).toEqual([]);
    const now = studio.entities.get(id);
    return { now: now?.kind === "cut" ? readVersion(now.data) : undefined, said };
  }
  const places = { title: { x: 10, y: 10, w: 60, size: 12 }, line: { x: 10, y: 50, w: 60, size: 5 }, logo: { x: 100, y: 100, w: 20 } };

  it("keeps the logo one moved and the words the other wrote", async () => {
    const { now, said } = await both(
      (old) => ({ ...old, places: { logo: { x: 0, y: 0, w: 20 } } }),
      (old) => ({ ...old, words: { ...old.words, title: "Late supper" } }),
    );
    expect(now).toMatchObject({ words: { title: "Late supper" }, places: { logo: { x: 0, y: 0, w: 20 } } });
    expect(said).not.toHaveBeenCalled();
  });

  it("keeps both when each moved another piece", async () => {
    const { now } = await both(
      (old) => ({ ...old, places: { ...old.places, logo: { x: 0, y: 0, w: 30 } } }),
      (old) => ({ ...old, places: { ...old.places, title: { x: 50, y: 50, w: 60, size: 12 } } }),
      { ...design(), places },
    );
    expect(now?.places).toMatchObject({ logo: { x: 0, y: 0, w: 30 }, title: { x: 50, y: 50 }, line: { x: 10, y: 50 } });
  });

  it("says nothing about numbers when both moved the same piece, and mine is on top", async () => {
    const { now, said } = await both(
      (old) => ({ ...old, places: { ...old.places, logo: { x: 0, y: 0, w: 30 } } }),
      (old) => ({ ...old, places: { ...old.places, logo: { x: 50, y: 0, w: 30 } } }),
      { ...design(), places },
    );
    expect(now?.places.logo?.x).toBe(50);
    expect(said).not.toHaveBeenCalled();
  });

  describe("with colors", () => {
    const YELLOW = "#f2c14e";
    const scheme = (old: Version): Version => ({ ...old, colors: { ground: YELLOW, ink: "#14161a", accent: "#14161a" }, inks: {} });
    const headline = (old: Version): Version => ({ ...old, inks: { title: YELLOW } });

    it.each([["mine is the scheme", headline, scheme], ["mine is the headline", scheme, headline]])("keeps the scheme whole when %s, so the headline is not on its own color", async (_, theirs, mine) => {
      const { now } = await both(theirs, mine);
      expect(now).toMatchObject({ colors: { ground: YELLOW, ink: "#14161a" }, inks: {} });
      expect(now?.inks.title).toBeUndefined();
    });

    it("keeps two lines that each of them colored, and words with a scheme", async () => {
      const lines = await both(headline, (old) => ({ ...old, inks: { ...old.inks, fine: "#ffffff" } }));
      expect(lines.now?.inks).toEqual({ title: YELLOW, fine: "#ffffff" });
      const words = await both(scheme, (old) => ({ ...old, words: { ...old.words, title: "Late supper" } }));
      expect(words.now).toMatchObject({ colors: { ground: YELLOW }, words: { title: "Late supper" } });
    });

    it("never mixes two schemes", async () => {
      const { now } = await both(scheme, (old) => ({ ...old, colors: { ground: "#fbf6ea", ink: "#14161a", accent: "#7a2217" } }));
      expect(now?.colors).toEqual({ ground: "#fbf6ea", ink: "#14161a", accent: "#7a2217" });
    });
  });

  it("takes a new typeface and new words together", async () => {
    const { now } = await both(
      (old) => ({ ...old, face: { family: "Bebas Neue" } }),
      (old) => ({ ...old, words: { ...old.words, title: "" } }),
    );
    expect(now).toMatchObject({ words: { title: "" }, face: { family: "Bebas Neue" } });
  });
});

describe("a picture on its way", () => {
  it("still gets to its version after a reload", async () => {
    const id = await version();
    store.close();
    await open(() => Promise.reject(new TypeError("offline")));
    await store.uploads.add([picture()], { projectId: PROJECT, silentOnly: false, goal: { to: "picture", cutId: id } });
    store.close();
    await open();
    await vi.waitFor(() => {
      const cut = studio.entities.get(id);
      expect(cut?.kind === "cut" && readVersion(cut.data)?.picture?.id).toBeTruthy();
    });
  });

  describe("to a version", () => {
    /** Two sizes of one version, on a device that is offline from here on. */
    async function twoSizes() {
      const id = await version();
      const [head] = versionsIn(store, PROJECT);
      if (!head) throw new Error("No version.");
      addSizes(store, head, [{ ...head.version, ...sizeNamed("story") }]);
      await vi.waitFor(() => expect(store.waitingCount).toBe(0));
      const story = store.list("cut", PROJECT).find((cut) => cut.data.versionOf === id)?.id ?? "";
      store.close();
      let isOffline = true;
      await open((path, init) => (isOffline ? Promise.reject(new TypeError("offline")) : studio.fetch(path, init)));
      const hook = renderHook(() => ({ here: useSwapPicture(PROJECT, id), story: useSwapPicture(PROJECT, story), coming: useComingPicture(id), comingToStory: useComingPicture(story) }), { wrapper });
      act(() => hook.result.current.here.files([picture()]));
      await vi.waitFor(() => expect(hook.result.current.coming).toBeTruthy());
      const reconnect = async () => {
        isOffline = false;
        window.dispatchEvent(new Event("online"));
        await vi.waitFor(() => expect(store.waitingCount).toBe(0));
        await new Promise((resolve) => setTimeout(resolve, 300));
      };
      const saved = () => {
        const cut = studio.entities.get(id);
        return cut?.kind === "cut" ? readVersion(cut.data)?.picture?.id : undefined;
      };
      return { hook, reconnect, saved, story };
    }

    it("stops when he takes the picture off, whichever size he is on", async () => {
      const { hook, reconnect, saved } = await twoSizes();
      act(() => hook.result.current.story.clear());
      expect(hook.result.current.coming).toBeUndefined();
      expect(store.uploads.waitingFor(PROJECT)).toHaveLength(0);
      await reconnect();
      expect(saved()).toBeUndefined();
    });

    it("is in every size at once, and a file of any size waits for it", async () => {
      const { hook, reconnect, saved, story } = await twoSizes();
      expect(hook.result.current.comingToStory).toBeTruthy();
      let isReady = false;
      const ready = whenSent(store, story).then(() => (isReady = true));
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(isReady).toBe(false);
      await reconnect();
      await ready;
      const cut = studio.entities.get(story);
      expect(saved()).toBeTruthy();
      expect(cut?.kind === "cut" && readVersion(cut.data)?.picture?.id).toBe(saved());
    });

    it("never goes over one he chose after it", async () => {
      await add("asset", "later", image("later"), null);
      const { hook, reconnect, saved } = await twoSizes();
      act(() => hook.result.current.story.asset("later"));
      await vi.waitFor(() => expect(hook.result.current.coming).toBeUndefined());
      await reconnect();
      await vi.waitFor(() => expect(saved()).toBe("later"));
    });
  });

  it("gives way to another one he drops after it, for good", async () => {
    let isOffline = true;
    store.close();
    await open((path, init) => (isOffline ? Promise.reject(new TypeError("offline")) : studio.fetch(path, init)));
    const hook = renderHook(() => useAddPicture(PROJECT), { wrapper });
    act(() => hook.result.current.files([picture("first.png")]));
    act(() => hook.result.current.files([picture("second.png")]));
    expect(store.uploads.waitingFor(PROJECT).map(({ name }) => name)).toEqual(["second.png"]);
    isOffline = false;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(store.list("reference", PROJECT)).toHaveLength(1));
    expect(store.list("reference", PROJECT)[0]?.data.title).toContain("second");
  });

  it("from another project gives way too, when he chose again or took it out while it was brought here", async () => {
    await add("asset", "slow", image("slow"), "another-project");
    await add("asset", "quick", image("quick"), null);
    const arrive: (() => void)[] = [];
    vi.spyOn(store.api, "adopt").mockImplementation(() => new Promise((resolve) => arrive.push(() => resolve("slow"))));
    const hook = renderHook(() => useAddPicture(PROJECT), { wrapper });
    const chosen = () => store.list("reference", PROJECT).map(({ data }) => data.assetId);
    act(() => hook.result.current.asset("slow"));
    act(() => hook.result.current.asset("quick"));
    await vi.waitFor(() => expect(chosen()).toEqual(["quick"]));
    act(() => hook.result.current.asset("slow"));
    act(() => hook.result.current.clear());
    for (const each of arrive) each();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(arrive).toHaveLength(2);
    expect(chosen()).toEqual([]);
  });

  it("does not come back after he took it out", async () => {
    store.close();
    await open(() => Promise.reject(new TypeError("offline")));
    const hook = renderHook(() => ({ shown: useStartPicture(PROJECT), add: useAddPicture(PROJECT) }), { wrapper });
    act(() => hook.result.current.add.files([picture()]));
    await vi.waitFor(() => expect(store.uploads.waitingFor(PROJECT)).toHaveLength(1));
    act(() => hook.result.current.add.clear());
    await vi.waitFor(() => expect(store.uploads.waitingFor(PROJECT)).toHaveLength(0));
    expect(hook.result.current.shown).toBeUndefined();
  });
});

describe("where a picture comes from", () => {
  /** A film with a scene that has somebody in it, and a picture of it. */
  async function scene(more: Partial<DataOf<"scene">>, line: Partial<DataOf<"beat">> = {}) {
    await add("scene", "kitchen", { order: "a0", title: "Kitchen", status: "open", action: "", sound: "", ...more }, "a-film");
    await add("beat", "line", { sceneId: "kitchen", order: "a0", line: "Hot.", characterId: "gordo", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], ...line }, "a-film");
  }

  it("is found when he takes it from the library: the scene it was the picture of, and who is in it", async () => {
    await add("asset", "drawn", image("drawn"), "a-film");
    await scene({}, { frameAssetId: "drawn" });
    const adopt = vi.spyOn(store.api, "adopt").mockResolvedValue("drawn");
    await expect(bringIn(store, PROJECT, "drawn")).resolves.toEqual({ id: "drawn" });
    expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ madeFrom: ["drawn", "kitchen", "line", "gordo"] }));
  });

  it("goes along to a product's kit too, which is in no film", async () => {
    await add("asset", "drawn", image("drawn"), "a-film");
    await scene({ frameAssetId: "drawn" });
    const adopt = vi.spyOn(store.api, "adopt").mockResolvedValue("copy");
    const onReady = vi.fn();
    await bringToKit(store, "drawn", onReady);
    expect(onReady).toHaveBeenCalledExactlyOnceWith("copy");
    expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ madeFrom: ["drawn", "kitchen", "line", "gordo"] }));
    expect(adopt.mock.calls[0]?.[0]).not.toHaveProperty("projectId");
  });

  it("makes a new file of the studio's own picture then, and uses one that no film shows as it is", async () => {
    await add("asset", "pot", image("pot"), null);
    await expect(bringIn(store, PROJECT, "pot")).resolves.toEqual({ id: "pot" });
    await scene({ frameAssetId: "pot" });
    const adopt = vi.spyOn(store.api, "adopt");
    const said = vi.spyOn(store, "say");
    // jsdom can't draw, so it says so, and nothing goes on without what it answers for.
    await expect(bringIn(store, PROJECT, "pot")).resolves.toBeNull();
    expect(adopt).not.toHaveBeenCalled();
    expect(said).toHaveBeenCalledOnce();
  });

  it("goes along with a copy from another project, so its rights and its people do too", async () => {
    await add("asset", "shot-in-a-film", image("shot-in-a-film"), "another-project");
    const adopt = vi.spyOn(store.api, "adopt").mockResolvedValue("shot-in-a-film");
    await bringIn(store, PROJECT, "shot-in-a-film", ["scene", "gail"]);
    expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ projectId: PROJECT, rights: "cleared", madeFrom: ["shot-in-a-film", "scene", "gail"] }));
  });

  it("decides whether a typeface can be used here", async () => {
    const font = { ...image("anton"), name: "Anton-Regular.ttf", mime: "font/ttf", media: "document" as const };
    const kit = { ...KIT, fonts: ["Anton"] };
    await add("brand", "with-font", kit, null);
    await add("asset", "theirs", font, "another-project");
    const faces = () => facesOf(store, PROJECT, store.get("brand", "with-font"));
    // The studio would refuse a design with it.
    expect(faces()).toEqual([]);
    await add("asset", "ours", { ...font, sha256: "ours" }, null);
    expect(faces()).toMatchObject([{ fileId: "ours" }]);
  });
});

describe("more sizes", () => {
  it("say what the version says by the time they are laid out, and are never made twice", async () => {
    await version();
    const [head] = versionsIn(store, PROJECT);
    if (!head) throw new Error("No version.");
    const laidOut = [{ ...head.version, ...sizeNamed("story") }];
    editVersion(store, head.cut.id, (now) => ({ ...now, words: { ...now.words, title: "Late supper" }, picture: { id: "new" } }), "Meanwhile");
    addSizes(store, head, laidOut);
    addSizes(store, head, laidOut);
    const sizes = store.list("cut", PROJECT).flatMap(({ data }) => readVersion(data) ?? []);
    expect(sizes).toHaveLength(2);
    expect(sizes.map(({ words, picture: shown }) => [words.title, shown?.id])).toEqual([["Late supper", "new"], ["Late supper", "new"]]);
  });
});

describe("the same size from two devices", () => {
  /** Both made a story. The other device's comes in after ours. */
  async function twice(theirs: (story: Version) => Version = (story) => story) {
    const id = await version();
    const [head] = versionsIn(store, PROJECT);
    if (!head) throw new Error("No version.");
    addSizes(store, head, [{ ...head.version, ...sizeNamed("story") }]);
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    const mine = store.list("cut", PROJECT).find(({ data }) => data.versionOf === id);
    const made = mine && readVersion(mine.data);
    if (!mine || !made) throw new Error("No size.");
    const other = newId();
    await add("cut", other, { ...mine.data, ...writeVersion(theirs(made)) });
    return { head, mine, other };
  }
  const stories = (head: { cut: Parameters<typeof sizesIn>[1] }) => sizesIn(store, head.cut).filter(({ cut }) => cut.data.versionOf).map(({ cut }) => cut.id);

  it("is there once, stays so whichever one is changed, and goes with one press", async () => {
    const { head, mine, other } = await twice();
    const placesOf = (id: string) => {
      const cut = store.get("cut", id);
      return cut && readVersion(cut.data)?.places;
    };
    expect(stories(head)).toEqual([mine.id]);
    const twin = store.get("cut", other);
    expect(twin && shownFor(store, twin).id).toBe(mine.id);
    // Each device can be on its own. Nobody is moved, and both say the same after every edit.
    for (const [id, x] of [[mine.id, 5], [other, 80]] as const) {
      const places = { title: { x, y: 0, w: 50 } };
      act(() => void editVersion(store, id, (now) => ({ ...now, places }), "Move the headline"));
      expect([placesOf(mine.id), placesOf(other)]).toEqual([places, places]);
      expect(stories(head)).toEqual([mine.id]);
    }
    act(() => void editVersion(store, head.cut.id, (now) => ({ ...now, words: { ...now.words, title: "Late supper" } }), "Change the words"));
    expect(stories(head)).toEqual([mine.id]);
    act(() => removeSize(store, twin ?? mine, "Story"));
    expect(store.list("cut", PROJECT).map(({ id }) => id)).toEqual([head.cut.id]);
    act(() => void store.undo());
    expect(stories(head)).toEqual([mine.id]);
  });

  it("is there twice when they differ, so nothing he did is hidden", async () => {
    const { head, mine, other } = await twice((story) => ({ ...story, places: { title: { x: 0, y: 0, w: 50 } } }));
    expect(stories(head).toSorted()).toEqual([mine.id, other].toSorted());
    act(() => removeSize(store, mine, "Story"));
    expect(stories(head)).toEqual([other]);
  });

  it("shows the notes on both, whichever one he is on, before and after an edit", async () => {
    const { mine, other } = await twice();
    await add("note", "ours", { body: "Larger", state: "draft", target: { cutId: mine.id }, source: "owner" });
    await add("note", "theirs", { body: "A smudge here", state: "draft", target: { cutId: other }, source: "owner" });
    const both = () => [mine.id, other].map((id) => notesOn(store, id).map((note) => note.id).toSorted());
    expect(both()).toEqual([["ours", "theirs"], ["ours", "theirs"]]);
    act(() => void editVersion(store, other, (now) => ({ ...now, places: { title: { x: 0, y: 0, w: 50 } } }), "Move the headline"));
    expect(both()).toEqual([["ours", "theirs"], ["ours", "theirs"]]);
    await vi.waitFor(() => expect(store.waitingCount).toBe(0));
    expect(store.lostEdits()).toEqual([]);
  });

  it("stays while he writes a note on it, and asks him about the note when somebody took it away", async () => {
    const { mine } = await twice();
    const hook = renderHook(() => useNoting(PROJECT, mine.id), { wrapper });
    act(() => hook.result.current.start());
    for (const { id, data } of store.list("cut", PROJECT)) if (data.versionOf) await studio.write({ label: "Remove Story", ops: [{ op: "delete", id, baseRev: studio.entities.get(id)?.rev ?? 1 }] });
    await vi.waitFor(() => expect(store.replica.serverCopy(mine.id)?.deleted).toBe(true));
    expect(store.get("cut", mine.id)).toBeTruthy();
    expect(hook.result.current.isOn).toBe(true);
    act(() => {
      leaveNote(store, PROJECT, { body: "A smudge by the pot", target: { cutId: mine.id }, source: "owner" });
      hook.result.current.stop();
    });
    // Nothing he wrote is gone: it is a note, or he is asked about it.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const said = [...store.list("note", PROJECT).map(({ data }) => data.body), ...store.lostEdits().flatMap(({ words }) => words)];
    expect(said).toContain("A smudge by the pot");
  });

  it("never lets the first size go by itself, because the others are on it", async () => {
    const { head } = await twice();
    act(() => removeSize(store, head.cut, "Square"));
    expect(store.get("cut", head.cut.id)).toBeTruthy();
  });
});

describe("what holds a file back", () => {
  it("is asked about again when it changes behind the picture, not only on it", async () => {
    await add("asset", "clip", { ...image("clip"), rights: "unknown" }, null);
    await add("asset", "frame", { ...image("frame"), madeFrom: ["clip"] });
    const id = addVersion(store, PROJECT, { ...design(), picture: { id: "frame" } });
    await vi.waitFor(() => expect(studio.entities.get(id)).toBeTruthy());
    vi.spyOn(store.api, "checkExport").mockImplementation(async () => (store.get("asset", "clip")?.data.rights === "cleared" ? [] : [{ code: "rights_unknown", message: "Nobody has said whether we may use “clip”.", kind: "asset", id: "clip" }]));
    const cut = store.get("cut", id);
    if (!cut) throw new Error("No cut.");
    const hook = renderHook(() => useRightsCheck(cut), { wrapper });
    await vi.waitFor(() => expect(hook.result.current.problems).toHaveLength(1));
    act(() => setRights(store, ["clip"], "cleared"));
    await vi.waitFor(() => expect(hook.result.current.problems).toEqual([]));
  });
});

describe("no brand", () => {
  beforeEach(async () => {
    await add("brand", "kit", KIT, null);
  });
  const kit = () => renderHook(() => useKit(PROJECT), { wrapper }).result.current;

  it("stays that way after a reload, and once there is a version", async () => {
    expect(kit().kit?.id).toBe("kit");
    const { choose } = kit();
    act(() => choose(null));
    expect(kit().kit).toBeUndefined();
    await version();
    // Another device has never heard of what he said here, but it sees the project.
    localStorage.clear();
    expect(kit().kit).toBeUndefined();
  });

  it("is not what he gets when he picked a design in the brand", async () => {
    addVersion(store, PROJECT, design(), "kit");
    localStorage.clear();
    expect(kit().kit?.id).toBe("kit");
  });
});

describe("a new picture", () => {
  const square = sizeNamed("square");
  const shots = () => store.list("shot", PROJECT);
  const paid = { provider: "higgsfield", model: "x", quoteCenticredits: 75, reservedCenticredits: 75 };
  const lose = async (shotId: string) => {
    await add("job", `job-${shotId}`, { type: "generate", input: { shotId }, status: "failed", attempt: 1, paid: { ...paid, state: "unknown" } });
    await add("take", `take-${shotId}`, { shotId, number: 1, jobId: `job-${shotId}`, recipe: { provider: "higgsfield", model: "x", prompt: "", params: {}, referenceAssetIds: [] }, status: "waiting" });
  };
  beforeEach(() => void vi.spyOn(store.api, "quote").mockResolvedValue([]));

  it("is priced for the shape he wants now, also with the same words", () => {
    askForPicture(store, PROJECT, "A red pot", square);
    askForPicture(store, PROJECT, "A red pot", sizeNamed("story"));
    expect(shots()).toHaveLength(1);
    expect(store.get("project", PROJECT)?.data.aspect).toBe("9:16");
  });

  it("is not asked for again while nobody knows whether it was charged, whatever he asked for since", async () => {
    askForPicture(store, PROJECT, "A red pot", square);
    const [pot] = shots();
    await vi.waitFor(() => expect(studio.entities.get(pot?.id ?? "")).toBeTruthy());
    await lose(pot?.id ?? "");
    askForPicture(store, PROJECT, "A blue pan", square);
    // The unclear one is still what he sees, because only he can settle it.
    expect(makingIn(store, PROJECT)).toMatchObject({ shot: { id: pot?.id }, standing: { type: "unknown" } });
    const booking = bookingFor(store, PROJECT);
    booking.close();
    askForPicture(store, PROJECT, "A red pot", sizeNamed("story"));
    expect(shots()).toHaveLength(2);
    expect(booking.get().asking).toBeUndefined();
  });
});

describe("a finished file", () => {
  it("is made again when he changed something meanwhile, and never passed off as the old version", async () => {
    const id = await version();
    const made: number[] = [];
    vi.spyOn(store, "startJob").mockImplementation(async (job) => {
      const { rev } = job.input as { rev: number };
      made.push(rev);
      if (made.length === 1) {
        editVersion(store, id, (now) => ({ ...now, words: { ...now.words, title: "Late supper" } }), "Change the words");
        await vi.waitFor(() => expect(store.waitingCount).toBe(0));
      }
      const isStale = studio.entities.get(id)?.rev !== rev;
      const over = isStale ? { status: "failed" as const, error: "This changed while its file was being made. Make it again." } : { status: "succeeded" as const, result: { assetIds: [] } };
      await add("job", job.id, { type: "export", input: { ...job.input }, attempt: 1, ...over });
    });
    await expect(makeFiles(store, id, ["picture"])).resolves.toEqual([]);
    expect(made).toEqual([1, 2]);
  });
});
