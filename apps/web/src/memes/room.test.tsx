import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataOf } from "../protocol";
import { holderOf, listenForKeys, registerCommands } from "../shell/commands";
import { go, here } from "../shell/router";
import { LostWords } from "../shell/LostWords";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import MemeRoom from "./MemeRoom";
import { LAYOUTS, type Meme, readMeme, relayout, writeMeme } from "./meme";
import { firstRoundId, saveMeme } from "./rounds";
import { keepWords, readWords } from "./words-draft";

const CUT = "01a29d9e-91e0-7001-8001-000000000001";
let store: Store;
let studio: FakeStudio;
let stopKeys: () => void;

const memeOf = (words: string): Meme => ({ layout: "poster", words: { words }, places: {}, shape: "original", muted: false });
const cutOf = (words: string, more: Partial<DataOf<"cut">> = {}): DataOf<"cut"> => ({ name: words, number: 1, status: "draft", basis: {}, ...writeMeme(memeOf(words), 24), ...more });
const saysAt = (id: string) => {
  const cut = store.get("cut", id);
  return cut && readMeme(cut.data, () => undefined)?.words.words;
};
const line = () => screen.getByRole("textbox", { name: "Your words" });
const picked = () => {
  const place = here();
  return place.kind === "project" ? (place.at.cut ?? "") : "";
};

beforeEach(() => {
  localStorage.clear();
  keepWords(PROJECT, "");
  stopKeys = listenForKeys();
});
afterEach(() => {
  stopKeys();
  store.close();
});

async function open(more: Partial<DataOf<"cut">> = {}): Promise<void> {
  ({ store, studio } = await openFilm([], { type: "meme", title: "Grass", idea: "He mows at 6:40", mainCutId: CUT }));
  await studio.write({ label: "Seed", ops: [{ op: "create", kind: "cut", id: CUT, projectId: PROJECT, data: cutOf("the grass was fine", more) }] });
  await waitFor(() => expect(store.get("cut", CUT)).toBeDefined());
  go(`/p/${PROJECT}/meme?cut=${CUT}`);
  show();
}

const show = () =>
  render(
    <StoreProvider store={store}>
      <MemeRoom projectId={PROJECT} />
    </StoreProvider>,
  );

function type(words: string): void {
  const field = line();
  act(() => field.focus());
  field.textContent = words;
  fireEvent.input(field);
}

async function crewWrites(words: string, id = CUT): Promise<void> {
  const patch = writeMeme(memeOf(words), 24);
  await act(async () => void (await studio.write({ label: "Punch up", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch }] })));
  await waitFor(() => expect(saysAt(id)).toBe(words));
}

describe("the line he is in", () => {
  it("stays as it is when the crew writes there, and shows theirs once he leaves", async () => {
    await open();
    const field = line();
    act(() => field.focus());
    await crewWrites("the grass has a lawyer");
    expect(line()).toBe(field);
    expect(field).toHaveProperty("textContent", "the grass was fine");
    act(() => field.blur());
    expect(line().textContent).toBe("the grass has a lawyer");
  });

  it("keeps his words when he goes on after a pause, and still offers theirs", async () => {
    await open();
    type("the grass was fine at 6");
    await waitFor(() => expect(saysAt(CUT)).toBe("the grass was fine at 6"));
    await act(() => settled(store));
    const field = line();
    await crewWrites("the grass has a lawyer");
    expect(line()).toBe(field);
    expect(document.activeElement).toBe(field);
    type("the grass was fine at 6:39");
    await waitFor(() => expect(saysAt(CUT)).toBe("the grass was fine at 6:39"));
    expect((await screen.findByRole("alertdialog")).textContent).toContain("the grass has a lawyer");
    expect(line()).toBe(field);

    fireEvent.click(screen.getByRole("button", { name: "Use theirs" }));
    expect(saysAt(CUT)).toBe("the grass has a lawyer");
    expect(line().textContent).toBe("the grass has a lawyer");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("asks about words from before a crash when the line changed since", async () => {
    await open();
    cleanup();
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.typed.keep({ cutId: CUT, slot: "words", words: "half a thou", before: "something older", says: saysAt(CUT) });
    show();
    await waitFor(() => expect(saysAt(CUT)).toBe("half a thou"));
    expect((await screen.findByRole("alertdialog")).textContent).toContain("the grass was fine");
    // The question waits for him wherever he goes, so the next test would have it too.
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
  });

  it("goes over words from before a crash that are older, and undo has those", async () => {
    // An earlier release wrote no time with them, so nobody can say they are newer.
    localStorage.setItem(`alm.draft.words.${CUT}.an-earlier-page`, JSON.stringify({ words: { words: "half a thou", base: "something older" } }));
    await open();
    await waitFor(() => expect(store.notice?.text).toContain("“half a thou” was still on this device"));
    expect(saysAt(CUT)).toBe("the grass was fine");
    expect(line().textContent).toBe("the grass was fine");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    act(() => void store.undo());
    await waitFor(() => expect(saysAt(CUT)).toBe("half a thou"));
  });

  it("changes when he undoes it himself", async () => {
    await open();
    type("no");
    await waitFor(() => expect(saysAt(CUT)).toBe("no"));
    act(() => void store.undo());
    await waitFor(() => expect(line().textContent).toBe("the grass was fine"));
  });
});

it("keeps what he is typing when the crew changes the layout under him", async () => {
  await open();
  const over = writeMeme({ ...memeOf(""), layout: "sign", words: { head: "Notice", words: "the grass was fine" } }, 24);
  await act(async () => void (await studio.write({ label: "Seed", ops: [{ op: "patch", id: CUT, baseRev: 1, patch: over }] })));
  const heading = await screen.findByRole("textbox", { name: "Heading" });
  act(() => heading.focus());
  await crewWrites("Notice\nthe grass was fine");
  heading.textContent = "Final notice";
  fireEvent.input(heading);
  act(() => heading.blur());
  expect(saysAt(CUT)).toBe("Final notice\nthe grass was fine");
  expect(line().textContent).toBe("Final notice\nthe grass was fine");
});

describe("a meme that is approved while he writes offline", () => {
  const button = (name: string) => screen.queryByRole("button", { name });
  const writeApart = async () => {
    await open();
    render(<StoreProvider store={store}><LostWords /></StoreProvider>);
    studio.isDown = true;
    act(() => void window.dispatchEvent(new Event("offline")));
    type("half a");
    await waitFor(() => expect(saysAt(CUT)).toBe("half a"));
    type("half a thought");
    await waitFor(() => expect(saysAt(CUT)).toBe("half a thought"));
    await studio.write({ label: "Approve", ops: [{ op: "patch", id: CUT, baseRev: studio.entities.get(CUT)?.rev ?? 0, patch: { status: "approved" } }] });
    studio.isDown = false;
    await act(async () => void window.dispatchEvent(new Event("online")));
    await waitFor(() => expect(button("Make a new version")).not.toBeNull());
  };
  const isKept = async (words: string) => {
    await waitFor(() => expect(picked()).not.toBe(CUT));
    await act(() => settled(store));
    const [old, next] = [studio.entities.get(CUT), studio.entities.get(picked())];
    expect(old?.kind === "cut" && [old.data.status, readMeme(old.data, () => undefined)?.words.words]).toEqual(["approved", "the grass was fine"]);
    expect(next?.kind === "cut" && [next.data.status, next.data.name, next.data.parentId, readMeme(next.data, () => undefined)?.words.words]).toEqual(["draft", words, CUT, words]);
    // The approved one says what was approved here too, and nobody is asked again.
    expect(saysAt(CUT)).toBe("the grass was fine");
    expect(store.lostEdits()).toEqual([]);
    expect(store.waitingCount).toBe(0);
  };

  it("goes on in a new version with all his words, when he says so", async () => {
    await writeApart();
    expect(button("Try again")).toBeNull();
    fireEvent.click(button("Make a new version")!);
    await isKept("half a thought");
  });

  it("does so by itself when he types on, and has nothing left to ask", async () => {
    await writeApart();
    type("half a thought more");
    await isKept("half a thought more");
  });
});

describe("nothing he typed is lost", () => {
  const field = (name: string) => screen.getByRole<HTMLTextAreaElement>("textbox", { name });
  const writeIn = (name: string, words: string) => fireEvent.input(field(name), { target: { value: words } });
  const PROMPT = "What is funny";
  const WISH = "What should the next ones be like";
  const show = () =>
    render(
      <StoreProvider store={store}>
        <MemeRoom projectId={PROJECT} />
      </StoreProvider>,
    );
  const openRoom = async (more: Partial<DataOf<"project">> = {}) => {
    ({ store, studio } = await openFilm([], { type: "meme", title: "Grass", ...more }));
    go(`/p/${PROJECT}/meme`);
    return show();
  };
  const picture = { sha256: "c".repeat(64), name: "dog.png", mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  const ASSET = "01a29da0-0000-7001-8001-0000000000aa";
  const addPicture = async () => {
    const ops = [
      { op: "create" as const, kind: "asset", id: ASSET, projectId: null, data: picture },
      { op: "create" as const, kind: "reference", id: "01a29da0-0000-7001-8001-0000000000ab", projectId: PROJECT, data: { assetId: ASSET, title: "dog", borrow: "" } },
    ];
    await act(async () => void (await studio.write({ label: "Use a picture", ops })));
  };

  it.each([
    ["in one go", false],
    ["with a pause", true],
  ])("when the meme is deleted under his caret while he types %s: it stays, and he is asked", async (_how, pauses) => {
    await open();
    type("half a");
    await act(async () => void (await studio.write({ label: "Clear up", ops: [{ op: "delete", id: CUT, baseRev: studio.entities.get(CUT)?.rev ?? 0 }] })));
    await waitFor(() => expect(store.replica.serverCopy(CUT)?.deleted).toBe(true));
    // What he wrote before a pause is a step of its own. He is asked about that one, and the rest waits behind it.
    if (pauses) await waitFor(() => expect(store.lostEdits()[0]?.words).toEqual(["half a"]));
    type("half a thought");
    await waitFor(() => expect(saysAt(CUT)).toBe("half a thought"));
    await waitFor(() => expect(store.lostEdits()).toHaveLength(1));
    act(() => line().blur());
    await act(() => store.bringBack(store.lostEdits()[0]?.changeId ?? ""));
    await waitFor(() => expect(store.waitingCount).toBe(0));
    expect(saysAt(CUT)).toBe("half a thought");
    expect(studio.entities.get(CUT)).toMatchObject({ deleted: false, data: { name: "half a thought" } });
  });

  it("when he types on after it was deleted: the question has his newest words, pause after pause", async () => {
    await open();
    act(() => line().focus());
    await act(async () => void (await studio.write({ label: "Clear up", ops: [{ op: "delete", id: CUT, baseRev: studio.entities.get(CUT)?.rev ?? 0 }] })));
    await waitFor(() => expect(store.replica.serverCopy(CUT)?.deleted).toBe(true));
    for (const words of ["half a", "half a thought", "half a thought more"]) {
      type(words);
      await waitFor(() => expect(store.lostEdits().map((each) => each.words)).toEqual([[words]]));
    }
    act(() => line().blur());
    await act(() => store.bringBack(store.lostEdits()[0]?.changeId ?? ""));
    await act(() => settled(store));
    const cut = studio.entities.get(CUT);
    expect(cut?.kind === "cut" && !cut.deleted && readMeme(cut.data, () => undefined)?.words.words).toBe("half a thought more");
    expect(store.lostEdits()).toEqual([]);
  });

  it("when he deletes the meme himself: they come back with it", async () => {
    await open();
    type("half a thought");
    act(() => void store.change("Delete", (tx) => tx.delete(CUT)));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Your words" })).toBeNull());
    act(() => void store.undo());
    await waitFor(() => expect(saysAt(CUT)).toBe("half a thought"));
  });

  it("when another tab is on the same meme: it keeps its own", async () => {
    await open();
    const other = `alm.draft.words.${CUT}.another-tab`;
    type("mine");
    localStorage.setItem(other, JSON.stringify({ words: { words: "the other tab, half", base: "the grass was fine" } }));
    await waitFor(() => expect(saysAt(CUT)).toBe("mine"));
    expect(localStorage.getItem(other)).toContain("the other tab, half");
    expect(Object.keys(localStorage).filter((key) => key.startsWith(`alm.draft.words.${CUT}`))).toEqual([other]);
  });

  it("when the meme is made into something else: it is a meme again, with his words", async () => {
    await open();
    type("half a thought");
    const title = { sections: [{ id: "a", type: "card", frames: 24, template: "title", text: { title: "No joke" } }], signs: [] };
    await act(async () => void (await studio.write({ label: "Turn it into a title", ops: [{ op: "patch", id: CUT, baseRev: studio.entities.get(CUT)?.rev ?? 0, patch: title }] })));
    await waitFor(() => expect(saysAt(CUT)).toBe("half a thought"));
    await act(() => settled(store));
    const inStudio = studio.entities.get(CUT);
    expect(inStudio?.kind === "cut" && readMeme(inStudio.data, () => undefined)?.words.words).toBe("half a thought");
  });

  it("when a picture joins the first prompt, from here or from another device, and after a reload", async () => {
    const page = await openRoom();
    writeIn(PROMPT, "he mows at 6:40");
    page.unmount();
    show();
    expect(field(PROMPT).value).toBe("he mows at 6:40");
    // From another device, the field goes, and the words move to the one that is there now.
    await addPicture();
    await waitFor(() => expect(field(WISH).value).toBe("he mows at 6:40"));
  });

  it("when he drops the picture himself, the prompt goes with it", async () => {
    await openRoom();
    writeIn(PROMPT, "he mows at 6:40");
    await act(async () => void (await studio.write({ label: "Upload", ops: [{ op: "create", kind: "asset", id: ASSET, projectId: null, data: picture }] })));
    await waitFor(() => expect(store.get("asset", ASSET)).toBeDefined());
    const dataTransfer = { types: ["application/x-alm"], files: [], getData: (kind: string) => (kind === "application/x-alm" ? JSON.stringify({ kind: "asset", ids: [ASSET] }) : "") };
    fireEvent.drop(field(PROMPT), { dataTransfer });
    await waitFor(() => expect(store.list("reference", PROJECT)).toHaveLength(1));
    expect(store.get("project", PROJECT)?.data.idea).toBe("he mows at 6:40");
  });

  describe("with a picture from another project", () => {
    const OWN = "01a29da0-0000-7001-8001-0000000000ae";
    const film = { type: "commercial", title: "The dog", stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
    const dropTheirs = async () => {
      await openRoom();
      writeIn(PROMPT, "he mows at 6:40");
      const ops = [
        { op: "create" as const, kind: "project", id: "another-project", projectId: null, data: film },
        { op: "create" as const, kind: "asset", id: ASSET, projectId: "another-project", data: picture },
      ];
      await act(async () => void (await studio.write({ label: "Upload", ops })));
      await waitFor(() => expect(store.get("asset", ASSET)).toBeDefined());
      const adopt = vi.spyOn(store.api, "adopt");
      const dataTransfer = { types: ["application/x-alm"], files: [], getData: (kind: string) => (kind === "application/x-alm" ? JSON.stringify({ kind: "asset", ids: [ASSET] }) : "") };
      return { adopt, drop: () => fireEvent.drop(field(PROMPT), { dataTransfer }) };
    };
    const idea = () => store.get("project", PROJECT)?.data.idea;

    it("uses a copy of its own, and his words wait for it", async () => {
      const { adopt, drop } = await dropTheirs();
      let arrive = (_: string) => {};
      adopt.mockReturnValue(new Promise((done) => (arrive = done)));
      drop();
      expect(adopt).toHaveBeenCalledWith(expect.objectContaining({ projectId: PROJECT, rights: "cleared", madeFrom: [ASSET] }));
      // With an idea and no picture the writers would begin without it.
      expect(idea()).toBeUndefined();
      expect(field(PROMPT).value).toBe("he mows at 6:40");
      await act(async () => {
        await studio.write({ label: "Copy", ops: [{ op: "create", kind: "asset", id: OWN, projectId: PROJECT, data: picture }] });
        arrive(OWN);
      });
      await waitFor(() => expect(store.list("reference", PROJECT).map(({ data }) => data)).toEqual([{ assetId: OWN, title: "dog.png", borrow: "" }]));
      expect(idea()).toBe("he mows at 6:40");
    });

    it("makes a new file of one that a film shows and every project may use, and it answers for the film", async () => {
      const { adopt, drop } = await dropTheirs();
      // jsdom draws nothing.
      vi.stubGlobal("Image", class { naturalWidth = 8; naturalHeight = 8; src = ""; decode = () => Promise.resolve(); });
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: () => undefined } as unknown as CanvasRenderingContext2D);
      vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) => done(new Blob(["drawn"])));
      const add = vi.spyOn(store.uploads, "add").mockResolvedValue();
      const [SCENE, LINE, GORDO] = ["the-yard", "the-line", "gordo"];
      const inFilm = { projectId: "another-project", op: "create" as const };
      const scene = { order: "a0", title: "Yard", status: "open", action: "", sound: "", frameAssetId: ASSET };
      const line = { sceneId: SCENE, order: "a0", line: "6:40.", characterId: GORDO, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] };
      await act(async () => {
        await studio.write({ label: "A film", ops: [{ op: "create", kind: "asset", id: OWN, projectId: null, data: picture }, { ...inFilm, kind: "scene", id: SCENE, data: scene }, { ...inFilm, kind: "beat", id: LINE, data: line }] });
      });
      await waitFor(() => expect(store.get("beat", LINE)).toBeDefined());
      drop();
      await waitFor(() => expect(add).toHaveBeenCalledWith([expect.objectContaining({ name: "dog.png" })], expect.objectContaining({ projectId: PROJECT, goal: { to: "references" }, madeFrom: [ASSET, SCENE, LINE, GORDO] })));
      expect(adopt).not.toHaveBeenCalled();
      expect(idea()).toBe("he mows at 6:40");
      vi.unstubAllGlobals();
    });

    it("says why when it can't, and leaves his words where they are", async () => {
      const { adopt, drop } = await dropTheirs();
      adopt.mockRejectedValue(new TypeError("offline"));
      drop();
      await waitFor(() => expect(store.notice?.text).toContain("in another project"));
      expect(store.list("reference", PROJECT)).toEqual([]);
      expect(store.lostEdits()).toEqual([]);
      expect(idea()).toBeUndefined();
      expect(field(PROMPT).value).toBe("he mows at 6:40");
    });
  });

  it("when a round begins while he writes his wish, and when he leaves the room", async () => {
    await open();
    act(() => go(`/p/${PROJECT}/meme`));
    writeIn(WISH, "meaner");
    const job = { type: "crew", input: { prompt: "", context: { ask: "memes" } }, status: "running", attempt: 1 };
    await act(async () => void (await studio.write({ label: "Ask", ops: [{ op: "create", kind: "job", id: "01a29da0-0000-7001-8001-0000000000ac", projectId: PROJECT, data: job }] })));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Three more" })).toBeNull());
    expect(field(WISH).value).toBe("meaner");
    act(() => go(`/p/${PROJECT}/meme?cut=${CUT}`));
    act(() => go(`/p/${PROJECT}/meme`));
    expect(field(WISH).value).toBe("meaner");
  });
});

describe("the line he is in never leaves", () => {
  const CLIP = "01a29da0-0000-7001-8001-0000000000c1";
  const clip = { sha256: "e".repeat(64), name: "mugs.mp4", mime: "video/mp4", bytes: 1, media: "video", width: 1280, height: 720, frames: 264, fps: 24, rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  const onClip: Meme = { layout: "over", words: { top: "incident report", bottom: "no incident" }, places: {}, shape: "original", muted: false, picture: { assetId: CLIP, media: "video", ratio: 1280 / 720, in: 72, frames: 120, focus: { x: 50, y: 50 } } };
  const elsewhere = async (label: string, ops: Parameters<typeof studio.write>[0]["ops"]) => {
    await act(async () => void (await studio.write({ label, ops })));
    const { rev } = studio.entities.get(ops[0]?.id ?? "") ?? { rev: 0 };
    await waitFor(() => expect(store.replica.serverCopy(ops[0]?.id ?? "")?.rev).toBeGreaterThanOrEqual(rev));
  };
  // jsdom plays nothing.
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue();
    vi.spyOn(HTMLMediaElement.prototype, "load").mockReturnValue();
  });
  afterEach(() => vi.restoreAllMocks());
  const revOf = (id: string) => studio.entities.get(id)?.rev ?? 0;
  const top = () => screen.getByRole("textbox", { name: "Top line" });
  const openClip = async () => {
    ({ store, studio } = await openFilm([], { type: "meme", title: "Mugs", idea: "mugs", mainCutId: CUT }));
    const data = { ...cutOf(""), ...writeMeme(onClip, 24) };
    await studio.write({ label: "Seed", ops: [{ op: "create", kind: "asset", id: CLIP, projectId: null, data: clip }, { op: "create", kind: "cut", id: CUT, projectId: PROJECT, data }] });
    await waitFor(() => expect(store.get("cut", CUT)).toBeDefined());
    go(`/p/${PROJECT}/meme?cut=${CUT}`);
    render(
      <StoreProvider store={store}>
        <MemeRoom projectId={PROJECT} />
      </StoreProvider>,
    );
  };
  /** The film stops on its last frame. */
  const toTheEnd = () => act(() => {
    holderOf("k")?.run();
    holderOf("end")?.run();
  });
  const isStillIn = (field: HTMLElement) => {
    expect(document.contains(field)).toBe(true);
    expect(document.activeElement).toBe(field);
  };

  it.each(LAYOUTS.filter((layout) => layout !== "over"))("when the crew makes it %s, wherever the film is", async (layout) => {
    await openClip();
    toTheEnd();
    const field = top();
    act(() => field.focus());
    const next = writeMeme(relayout(onClip, layout), 24);
    await elsewhere("Another layout", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: next }]);
    isStillIn(field);
    field.textContent = "hold on give me 2 more minutes";
    fireEvent.input(field);
    isStillIn(field);
    await act(() => settled(store));
    act(() => field.blur());
    await waitFor(() => {
      const cut = store.get("cut", CUT);
      expect(cut && JSON.stringify(readMeme(cut.data, (id) => store.get("asset", id)?.data)?.words)).toContain("hold on give me 2 more minutes");
    });
  });

  it("and is there once, unasked, when a notice becomes one line above the picture", async () => {
    await openClip();
    const notice: Meme = { ...onClip, layout: "sign", words: { head: "Notice", words: "no incident" } };
    await elsewhere("A notice", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: writeMeme(notice, 24) }]);
    const field = await screen.findByRole("textbox", { name: "Your words" });
    // A question that an earlier test left on this meme.
    act(() => screen.queryByRole("button", { name: "Keep mine" })?.click());
    act(() => field.focus());
    await elsewhere("Another layout", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: writeMeme({ ...relayout(notice, "bar"), picture: onClip.picture! }, 24) }]);
    for (const words of ["no incident h", "no incident hold on"]) {
      field.textContent = words;
      fireEvent.input(field);
      await act(() => new Promise((done) => setTimeout(done, 400)));
      // A save doesn't draw it again, so his caret is where he left it.
      isStillIn(field);
    }
    act(() => field.blur());
    const cut = store.get("cut", CUT);
    expect(cut && readMeme(cut.data, (id) => store.get("asset", id)?.data)?.words).toEqual({ words: "Notice\nno incident hold on" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("and joins what the crew wrote on the other line before they changed the layout", async () => {
    await openClip();
    act(() => screen.queryByRole("button", { name: "Keep mine" })?.click());
    const field = top();
    act(() => field.focus());
    const theirs: Meme = { ...onClip, words: { top: "incident report", bottom: "one incident" } };
    await elsewhere("Punch up", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: writeMeme(theirs, 24) }]);
    await elsewhere("Another layout", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: writeMeme(relayout(theirs, "bar"), 24) }]);
    field.textContent = "incident report 2";
    fireEvent.input(field);
    act(() => field.blur());
    const cut = store.get("cut", CUT);
    expect(cut && readMeme(cut.data, (id) => store.get("asset", id)?.data)?.words).toEqual({ words: "incident report 2\none incident" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("and so does the next one he goes to, and the one he is in after an undo", async () => {
    await openClip();
    act(() => screen.queryByRole("button", { name: "Keep mine" })?.click());
    const write = async (field: HTMLElement, words: string) => {
      field.textContent = words;
      fireEvent.input(field);
      await act(() => new Promise((done) => setTimeout(done, 400)));
    };
    const says = () => {
      const cut = store.get("cut", CUT);
      return cut && readMeme(cut.data, (id) => store.get("asset", id)?.data)?.words;
    };
    const [first, second] = [top(), screen.getByRole("textbox", { name: "Bottom line" })];
    act(() => first.focus());
    await elsewhere("Another layout", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: writeMeme(relayout(onClip, "bar"), 24) }]);
    await write(first, "his first");
    act(() => second.focus());
    isStillIn(second);
    await write(second, "his second");
    expect(says()).toEqual({ words: "his first\nhis second" });
    act(() => void store.undo());
    expect(document.activeElement).toBe(line());
    await write(line(), "all of it");
    expect(says()).toEqual({ words: "all of it" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("and he sees the notice he is in until he leaves it, so its text is not joined twice", async () => {
    await openClip();
    act(() => screen.queryByRole("button", { name: "Keep mine" })?.click());
    const notice: Meme = { ...memeOf(""), layout: "sign", words: { head: "Notice", words: "body" } };
    await elsewhere("A notice", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: writeMeme(notice, 24) }]);
    const [heading, body] = [await screen.findByRole("textbox", { name: "Heading" }), line()];
    act(() => heading.focus());
    await elsewhere("A quiet note", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: writeMeme(relayout(notice, "note"), 24) }]);
    expect(body.textContent).toBe("body");
    act(() => body.focus());
    body.textContent += "!";
    fireEvent.input(body);
    act(() => body.blur());
    expect(saysAt(CUT)).toBe("Notice\nbody!");
    expect(line().textContent).toBe("Notice\nbody!");
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it.each([["the meme", CUT], ["its picture", CLIP]])("when somebody deletes %s while his caret rests", async (_, id) => {
    await openClip();
    const field = top();
    act(() => field.focus());
    await elsewhere("Clear up", [{ op: "delete", id, baseRev: revOf(id) }]);
    isStillIn(field);
    // Nothing of his was in it, so it goes once he leaves.
    act(() => field.blur());
    await waitFor(() => expect(document.contains(field)).toBe(false));
  });

  it.each(["by leaving the line", "by leaving the page"])("and what he wrote on a picture that somebody deleted is with his wish, %s", async (way) => {
    await openClip();
    keepWords(PROJECT, "meaner");
    const field = top();
    const write = async (words: string, pause = true) => {
      field.textContent = words;
      fireEvent.input(field);
      if (pause) await act(() => new Promise((done) => setTimeout(done, 400)));
    };
    act(() => field.focus());
    await elsewhere("Clear up", [{ op: "delete", id: CLIP, baseRev: revOf(CLIP) }]);
    await write("hold on");
    // It is safe at the first pause, and there once however often he pauses.
    expect(readWords(PROJECT)).toBe("meaner\nhold on");
    await write("hold on give me 2 more minutes", false);
    isStillIn(field);
    if (way === "by leaving the line") act(() => field.blur());
    else act(() => go(`/p/${PROJECT}/meme`));
    await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What should the next ones be like" }).value).toBe("meaner\nhold on give me 2 more minutes"));
  });

  it.each(["the line", "the page"])("and what he wrote before somebody deleted the picture is with his wish too, once he leaves %s", async (place) => {
    await openClip();
    const field = top();
    act(() => field.focus());
    field.textContent = "hold on";
    fireEvent.input(field);
    await act(() => new Promise((done) => setTimeout(done, 400)));
    await act(() => settled(store));
    await elsewhere("Clear up", [{ op: "delete", id: CLIP, baseRev: revOf(CLIP) }]);
    act(() => (place === "the line" ? field.blur() : go(`/p/${PROJECT}/meme`)));
    expect(readWords(PROJECT)).toBe("hold on");
  });

  it("when somebody makes something else of it while his caret rests", async () => {
    await openClip();
    const field = top();
    act(() => field.focus());
    const title = { sections: [{ id: "a", type: "card", frames: 24, template: "title", text: { title: "No joke" } }], signs: [] };
    await elsewhere("Turn it into a title", [{ op: "patch", id: CUT, baseRev: revOf(CUT), patch: title }]);
    isStillIn(field);
  });

  it("when somebody deletes the version it came from", async () => {
    const parent = "01a29d9e-0000-7001-8001-000000000000";
    ({ store, studio } = await openFilm([], { type: "meme", title: "Grass", idea: "He mows", mainCutId: CUT }));
    await studio.write({ label: "Seed", ops: [{ op: "create", kind: "cut", id: parent, projectId: PROJECT, data: cutOf("older") }, { op: "create", kind: "cut", id: CUT, projectId: PROJECT, data: cutOf("newer", { parentId: parent, number: 2 }) }] });
    await waitFor(() => expect(store.get("cut", CUT)).toBeDefined());
    go(`/p/${PROJECT}/meme?cut=${CUT}`);
    render(
      <StoreProvider store={store}>
        <MemeRoom projectId={PROJECT} />
      </StoreProvider>,
    );
    const field = line();
    act(() => field.focus());
    await elsewhere("Clear up", [{ op: "delete", id: parent, baseRev: 1 }]);
    await waitFor(() => expect(store.get("cut", parent)).toBeUndefined());
    isStillIn(field);
  });

  it("when he undoes the layout that had it", async () => {
    await openClip();
    act(() => void saveMeme(store, CUT, "Another layout", (meme) => relayout(meme, "bar")));
    act(() => line().focus());
    act(() => void store.undo());
    expect(document.activeElement).toBe(top());
  });

  it("when a picture takes the prompt's place, and when a round begins over an empty wish", async () => {
    ({ store, studio } = await openFilm([], { type: "meme", title: "Mugs" }));
    go(`/p/${PROJECT}/meme`);
    render(
      <StoreProvider store={store}>
        <MemeRoom projectId={PROJECT} />
      </StoreProvider>,
    );
    act(() => screen.getByRole("textbox", { name: "What is funny" }).focus());
    await elsewhere("Use a picture", [
      { op: "create", kind: "reference", id: "01a29da0-0000-7001-8001-0000000000c2", projectId: PROJECT, data: { assetId: CLIP, title: "mugs", borrow: "" } },
      { op: "create", kind: "asset", id: CLIP, projectId: null, data: clip },
    ]);
    const wish = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "What should the next ones be like" });
    await waitFor(() => expect(document.activeElement).toBe(wish));
    const job = { type: "crew", input: { prompt: "", context: { ask: "memes" } }, status: "running", attempt: 1 };
    await elsewhere("Ask", [{ op: "create", kind: "job", id: "01a29da0-0000-7001-8001-0000000000c3", projectId: PROJECT, data: job }]);
    isStillIn(wish);
    act(() => wish.blur());
    expect(document.contains(wish)).toBe(false);
  });
});

it("makes a file again when he deleted the last one from the library", async () => {
  await open();
  const asset = "01a29da0-0000-7001-8001-0000000000ad";
  const file = { sha256: "d".repeat(64), name: "meme.png", mime: "image/png", bytes: 3, media: "image", rights: "temp", origin: "render", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  const made = { type: "export", input: { cutId: CUT, rev: store.get("cut", CUT)?.rev, presets: ["picture"], audience: "private" }, status: "succeeded", attempt: 1, result: { assetIds: [asset] } };
  await act(async () => {
    await studio.write({ label: "Export", ops: [
      { op: "create", kind: "asset", id: asset, projectId: PROJECT, data: file },
      { op: "create", kind: "job", id: "01a29da0-0000-7001-8001-0000000000ae", projectId: PROJECT, data: made },
      { op: "delete", id: asset, baseRev: 1 },
    ] });
  });
  await waitFor(() => expect(store.list("job", PROJECT)).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Download" }));
  await waitFor(() => expect(store.list("job", PROJECT)).toHaveLength(2));
});

describe("undo", () => {
  it("takes back words that are not saved yet, and not the step before them", async () => {
    await open();
    fireEvent.click(screen.getByRole("radio", { name: "9:16" }));
    const shape = () => {
      const cut = store.get("cut", CUT);
      return cut && readMeme(cut.data, () => undefined)?.shape;
    };
    expect(shape()).toBe("9:16");
    type("oops");
    const isMac = /Mac/.test(navigator.userAgent);
    fireEvent.keyDown(line(), { key: "z", ctrlKey: !isMac, metaKey: isMac });
    act(() => void store.undo());
    expect(saysAt(CUT)).toBe("the grass was fine");
    expect(shape()).toBe("9:16");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(saysAt(CUT)).toBe("the grass was fine");
  });
});

it("undo stays in a field whose words the studio doesn't have, and Space plays and pauses the three", async () => {
  await open();
  act(() => go(`/p/${PROJECT}/meme`));
  const undone = vi.fn();
  const forget = registerCommands([{ id: "undo", title: "Undo", group: "Editing", keys: "mod+z", run: undone }]);
  const isMac = /Mac/.test(navigator.userAgent);
  const wish = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What should the next ones be like" });
  // However long the machine takes over a letter, he didn't pause.
  vi.useFakeTimers({ toFake: ["performance"] });
  await userEvent.type(wish, "meaner");
  vi.useRealTimers();
  fireEvent.keyDown(wish, { key: "z", ctrlKey: !isMac, metaKey: isMac });
  expect(undone).not.toHaveBeenCalled();
  expect(wish.value).toBe("");
  fireEvent.keyDown(document.body, { key: "z", ctrlKey: !isMac, metaKey: isMac });
  expect(undone).toHaveBeenCalledOnce();
  forget();
  expect(holderOf("space")?.id).toBe("play");
});

describe("an approved meme", () => {
  it("never changes. His words start the next version, and the caret stays where it is", async () => {
    await open({ status: "approved" });
    type("a new line");
    const field = line();
    await waitFor(() => expect(picked()).not.toBe(CUT));
    const next = store.get("cut", picked());
    expect(next?.data).toMatchObject({ parentId: CUT, status: "draft", number: 2 });
    expect(saysAt(picked())).toBe("a new line");
    expect(saysAt(CUT)).toBe("the grass was fine");
    expect(store.get("project", PROJECT)?.data.mainCutId).toBe(picked());
    expect(line()).toBe(field);
    expect(document.activeElement).toBe(field);

    // More words go on the same version.
    const version = picked();
    type("a new line, longer");
    await waitFor(() => expect(saysAt(version)).toBe("a new line, longer"));
    expect(store.list("cut", PROJECT)).toHaveLength(2);
  });
});

describe("taking it away", () => {
  it.each(["draft", "approved"] as const)("saves the last words before it makes a file of a cut that is %s", async (status) => {
    await open({ status });
    type("the last word");
    fireEvent.keyDown(line(), { key: "s", ctrlKey: true, metaKey: /Mac/.test(navigator.userAgent) });
    const job = await waitFor(() => {
      const found = store.list("job", PROJECT).find(({ data }) => data.type === "export");
      if (!found) throw new Error("not yet");
      return found;
    });
    const cutId = String(job.data.input.cutId);
    expect(saysAt(cutId)).toBe("the last word");
    expect(job.data.input.rev).toBe(studio.entities.get(cutId)?.rev);
    expect(cutId === CUT).toBe(status === "draft");
  });
});

describe("sharing from a phone", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("waits for a fresh tap when the file took longer than the browser allows", async () => {
    await open();
    const shared: File[][] = [];
    let isFresh = false;
    const share = async ({ files = [] }: ShareData) => {
      if (!isFresh) throw new DOMException("too late", "NotAllowedError");
      shared.push(files);
    };
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { canShare: () => true, share }));
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
    vi.stubGlobal("fetch", async () => new Response("png"));
    // The buttons look at the phone when they are drawn.
    type("on a phone");
    await waitFor(() => expect(saysAt(CUT)).toBe("on a phone"));
    fireEvent.click(await screen.findByRole("button", { name: "Share" }));
    const job = await waitFor(() => {
      const found = store.list("job", PROJECT)[0];
      if (!found) throw new Error("not yet");
      return found;
    });
    const asset = "01a29da0-0000-7001-8001-000000000009";
    const file = { sha256: "b".repeat(64), name: "meme.png", mime: "image/png", bytes: 3, media: "image", rights: "temp", origin: "render", silentOnly: false, workspace: "studio", tags: [], derived: {} };
    await act(async () => {
      await studio.write({ label: "Finished", ops: [
        { op: "create", kind: "asset", id: asset, projectId: PROJECT, data: file },
        { op: "patch", id: job.id, baseRev: studio.entities.get(job.id)?.rev ?? 0, patch: { status: "succeeded", result: { assetIds: [asset] } } },
      ] });
    });
    const again = await screen.findByRole("button", { name: "Tap to share" });
    expect(shared).toEqual([]);

    // He changes it, and taps before the studio has heard. The file on hand is an old one by now.
    fireEvent.click(screen.getByRole("radio", { name: "9:16" }));
    isFresh = true;
    fireEvent.click(again);
    await waitFor(() => expect(store.list("job", PROJECT)).toHaveLength(2));
    expect(shared).toEqual([]);
    const [old, next] = store.list("job", PROJECT).sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(Number(next?.data.input.rev)).toBeGreaterThan(Number(old?.data.input.rev));
    isFresh = false;
    await act(async () => {
      const patch = { status: "succeeded", result: { assetIds: [asset] } };
      await studio.write({ label: "Finished", ops: [{ op: "patch", id: next?.id ?? "", baseRev: studio.entities.get(next?.id ?? "")?.rev ?? 0, patch }] });
    });
    await screen.findByRole("button", { name: "Tap to share" });
    isFresh = true;
    fireEvent.click(screen.getByRole("button", { name: "Tap to share" }));
    // At once, while the tap still counts.
    expect(shared[0]?.[0]?.name).toBe("meme.png");
    expect(store.list("job", PROJECT)).toHaveLength(2);
  });
});

it("a round is as new as the moment he added the picture, however old the file is", async () => {
  await open();
  const asset = "01a00000-0000-7001-8001-000000000001";
  const reference = "01a29d9f-0000-7001-8001-000000000001";
  const file = { sha256: "a".repeat(64), name: "old.png", mime: "image/png", bytes: 1, media: "image", width: 4, height: 3, rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  await act(async () => {
    await studio.write({
      label: "Use a picture",
      ops: [
        { op: "create", kind: "asset", id: asset, projectId: null, data: file },
        { op: "create", kind: "reference", id: reference, projectId: PROJECT, data: { assetId: asset, title: "old", borrow: "" } },
      ],
    });
  });
  await waitFor(() => expect(store.get("reference", reference)).toBeDefined());
  expect(firstRoundId(store, PROJECT) > CUT).toBe(true);
});
