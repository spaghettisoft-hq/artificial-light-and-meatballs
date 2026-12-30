import { setStatus } from "../story/scenes";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { linkIn, isSilent, titleFrom } from "../home/capture";
import { useTalkKeyName } from "../memo/key";
import { newId } from "../protocol";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { App } from "./App";
import { allFinders, holderOf, listenForKeys, registerCommands, useOnlyKeysOf } from "./commands";
import { excerpt, registerFinders } from "./finders";
import { score } from "./match";
import { type Room, roomIn, rooms } from "./rooms";
import { go, here, hrefOf, parsePlace, projectHref } from "./router";

let store: Store;
let stopKeys: () => void;
let stopFinders: () => void;
const PROJECT = "p1";

async function openApp(): Promise<void> {
  const studio = new FakeStudio();
  const project = { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
  const scene = { order: "a0", title: "The tree", status: "open", action: "", sound: "" };
  const beat = { sceneId: "s1", order: "a0", line: "The tree you rode your bike into.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] };
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "project", id: PROJECT, projectId: null, data: project },
      { op: "create", kind: "scene", id: "s1", projectId: PROJECT, data: scene },
      { op: "create", kind: "beat", id: "b1", projectId: PROJECT, data: beat },
    ],
  });
  // Long enough that no pause in his typing ends a step here, however slow the machine is.
  store = await Store.open({ database: `shell-${newId()}`, api: new Api(studio.fetch), pauseMs: 600_000 });
  store.start();
  await waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  render(
    <StoreProvider store={store}>
      <App />
    </StoreProvider>,
  );
}

beforeEach(() => {
  // jsdom has the element but not its modal behavior.
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
    this.open = false;
  };
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  go("/");
  stopKeys = listenForKeys();
  stopFinders = registerFinders();
});

afterEach(() => {
  cleanup();
  stopKeys();
  stopFinders();
  store?.close();
});

describe("a room that breaks", () => {
  afterEach(() => vi.restoreAllMocks());

  it("says so, leaves the rest of the app and his words alone, and opens again", async () => {
    // React reports every error it catches, which is what the console is for.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const board = rooms.find(({ id }) => id === "rough-cut");
    if (!board) throw new Error("There is no board.");
    let isBroken = true;
    const Board = () => {
      if (isBroken) throw new Error("boom");
      return <p>The wall</p>;
    };
    vi.spyOn(board, "load").mockResolvedValue({ default: Board });
    await openApp();
    act(() => go(projectHref(PROJECT, {}, "script")));
    await userEvent.type(await screen.findByRole("textbox", { name: "Line" }), " Twice.");
    act(() => go(projectHref(PROJECT, {}, "rough-cut")));
    expect((await screen.findByRole("alert")).textContent).toContain("This room tripped over a cable. Your words are safe.");
    expect(screen.getByRole("link", { name: "Script" })).toBeDefined();
    expect(store.get("beat", "b1")?.data.line).toBe("The tree you rode your bike into. Twice.");
    isBroken = false;
    await userEvent.click(screen.getByRole("button", { name: "Open it again" }));
    expect(await screen.findByText("The wall")).toBeDefined();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a film with no shots yet", () => {
  it("is shot in one press", async () => {
    await openApp();
    act(() => go(projectHref(PROJECT, {}, "produce")));
    expect(await screen.findByRole("button", { name: "Shoot it" })).toBeDefined();
  });
});

describe("moving between rooms", () => {
  it("goes to a room by its name in Cmd+K, and never asks the crew about it", async () => {
    await openApp();
    act(() => go(projectHref(PROJECT, { scene: "s1" }, "script")));
    await screen.findByRole("textbox", { name: "Line" });
    await userEvent.keyboard("{Control>}k{/Control}{Meta>}k{/Meta}");
    await userEvent.type(await screen.findByRole("combobox"), "storyb{Enter}");
    await waitFor(() => expect(here()).toMatchObject({ room: "rough-cut", at: { scene: "s1" } }));
    expect(store.list("job").filter(({ data }) => data.type === "crew")).toHaveLength(0);
    await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(here()).toMatchObject({ room: "produce" });
  });

  it("says what Cmd+Z took back when the words are in another room", async () => {
    await openApp();
    act(() => go(projectHref(PROJECT, {}, "script")));
    await userEvent.type(await screen.findByRole("textbox", { name: "Line" }), " Twice.");
    act(() => void store.undo());
    act(() => void store.redo());
    act(() => go(projectHref(PROJECT, { view: "review" }, "edit")));
    await waitFor(() => expect(screen.queryByRole("textbox", { name: "Line" })).toBeNull());
    await userEvent.keyboard(/Mac/.test(navigator.userAgent) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}");
    expect(await screen.findByText("Undid “Edit line”.")).toBeDefined();
  });
});

describe("what comes next", () => {
  it("is offered at the end of the script, and at the end of the wall, at the same place in the film", async () => {
    await openApp();
    act(() => go(projectHref(PROJECT, { scene: "s1", view: "script" }, "script")));
    const wall = await screen.findByRole("link", { name: "Move to Rough Cut" });
    // The line joins the address once he has been there for a moment.
    expect([`/p/${PROJECT}/rough-cut?scene=s1`, `/p/${PROJECT}/rough-cut?scene=s1&beat=b1`]).toContain(wall.getAttribute("href"));
    act(() => go(projectHref(PROJECT, { scene: "s1" }, "rough-cut")));
    // Shooting comes after his yes to every scene.
    expect(await screen.findByRole("button", { name: "Go through them" })).toBeDefined();
    expect(screen.queryByRole("link", { name: "Shoot it" })).toBeNull();
    act(() => setStatus(store, store.list("scene", PROJECT).map(({ id }) => id), "approved"));
    expect((await screen.findByRole("link", { name: "Shoot it" })).getAttribute("href")).toContain("/produce?");
  });
});

describe("capturing an idea for later", () => {
  // With the writers on, he goes to the pitches instead. See writers.test.tsx.
  beforeEach(() => localStorage.setItem("alm.writers", "off"));

  it("is ready to type on load, and Return makes the project", async () => {
    await openApp();
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
    expect(document.activeElement).toBe(box);
    await userEvent.type(box, "A dog runs a call center. It goes badly.{Enter}");
    const made = store.list("project").find(({ data }) => data.stage === "idea");
    expect(made?.data).toMatchObject({ title: "A dog runs a call center", idea: "A dog runs a call center. It goes badly." });
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
    expect(await screen.findByRole("link", { name: "A dog runs a call center, Idea" })).toBeDefined();
  });

  it("attaches a pasted link instead of typing it", async () => {
    await openApp();
    const box = await screen.findByRole("textbox", { name: "A new idea" });
    await userEvent.type(box, "Like this");
    await userEvent.paste("https://www.example.com/spot?v=1");
    await userEvent.keyboard("{Enter}");
    const [reference] = store.list("reference");
    expect(reference?.data).toMatchObject({ url: "https://www.example.com/spot?v=1", title: "example.com" });
    expect(store.get("project", reference?.projectId)?.data.title).toBe("Like this");
  });

  it("calls a lone picture a meme, and leaves an idea with words what it was", async () => {
    URL.createObjectURL ??= () => "blob:picture";
    URL.revokeObjectURL ??= () => undefined;
    await openApp();
    const box = await screen.findByRole("textbox", { name: "A new idea" });
    const paste = () => fireEvent.paste(box, { clipboardData: { files: [new File(["x"], "dog.png", { type: "image/png" })], getData: () => "" } });
    const isChecked = (name: string) => screen.getByRole<HTMLInputElement>("radio", { name }).checked;
    await userEvent.type(box, "A dog who sells umbrellas");
    paste();
    expect(isChecked("Video / Film")).toBe(true);
    fireEvent.click(await screen.findByRole("button", { name: "Remove dog.png" }));
    await userEvent.clear(box);
    paste();
    expect(isChecked("Meme")).toBe(true);
  });

  it("opens from anywhere with C", async () => {
    await openApp();
    act(() => go(projectHref(PROJECT)));
    await userEvent.keyboard("c");
    const sheet = await screen.findByRole("dialog", { name: "Capture an idea" });
    await userEvent.type(within(sheet).getByRole("textbox"), "From a project{Enter}");
    expect(store.list("project").some(({ data }) => data.title === "From a project")).toBe(true);
    expect(location.pathname).toBe("/");
    expect((await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" })).value).toBe("");
  });

  it("removes a clip's sound unless it is a meme or he keeps it", () => {
    const clip = new File([], "walk.mp4", { type: "video/mp4" });
    expect(isSilent({ file: clip }, "commercial")).toBe(true);
    expect(isSilent({ file: clip }, "presentation")).toBe(true);
    expect(isSilent({ file: clip }, "meme")).toBe(false);
    expect(isSilent({ file: clip, silent: false }, "commercial")).toBe(false);
    expect(isSilent({ file: clip, silent: true }, "meme")).toBe(true);
    expect(isSilent({ file: new File([], "score.mp3", { type: "audio/mpeg" }) }, "commercial")).toBe(false);
  });

  it("makes short titles from long ideas", () => {
    expect(titleFrom("A timer that judges you")).toBe("A timer that judges you");
    expect(titleFrom("A detective who can only solve crimes while eating dinner with the suspects and their mothers")).toBe("A detective who can only solve crimes");
    expect(titleFrom("A man hides his spare key so well that nobody can find it. Including him.")).toBe("A man hides his spare key");
    expect(titleFrom("A dentist, afraid of teeth, opens a practice for hens on the edge of a village")).toBe("A dentist, afraid of teeth");
    // Too short to go by, so it goes on.
    expect(titleFrom("What if a commercial for spaghetti told the truth about how long it takes")).toBe("What if a commercial for spaghetti told the…");
    expect(linkIn("see https://example.com")).toBeNull();
  });
});

describe("undo while writing an idea", () => {
  // He pauses when a test says so, and not when the machine takes long over a letter.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["performance"] }));
  afterEach(() => void vi.useRealTimers());
  const press = (field: Element, shift = false) => {
    const mac = /Mac/.test(navigator.userAgent);
    const event = new KeyboardEvent("keydown", { key: "z", shiftKey: shift, metaKey: mac, ctrlKey: !mac, bubbles: true, cancelable: true });
    act(() => void field.dispatchEvent(event));
  };
  const rename = () => act(() => void store.change("Rename it", (tx) => tx.patch("project", PROJECT, { title: "The Door" })));
  const title = () => store.get("project", PROJECT)?.data.title;

  it("takes back the typing first, does it again, and reaches the studio when nothing is left", async () => {
    await openApp();
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
    rename();
    await userEvent.type(box, "Second");
    await userEvent.clear(box);
    press(box);
    expect(box.value).toBe("Second");
    press(box);
    expect(box.value).toBe("");
    press(box, true);
    expect(box.value).toBe("Second");
    press(box);
    expect(title()).toBe("The Door");
    press(box);
    expect(title()).toBe("The Window");
  });

  it("does the same from the Edit menu, which sends no key press", async () => {
    await openApp();
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
    const menu = (on: Element, inputType: string) => {
      const event = new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true });
      act(() => void on.dispatchEvent(event));
      return event.defaultPrevented;
    };
    rename();
    await userEvent.type(box, "Second");
    expect(menu(box, "historyUndo")).toBe(true);
    expect(box.value).toBe("");
    press(box, true);
    expect(box.value).toBe("Second");
    menu(box, "historyUndo");
    menu(box, "historyRedo");
    expect(box.value).toBe("Second");
    // The browser may have another field in mind. He is in this one.
    const other = document.body.appendChild(document.createElement("textarea"));
    expect(menu(other, "historyUndo")).toBe(true);
    expect([box.value, title()]).toEqual(["", "The Door"]);
    menu(box, "historyUndo");
    expect(title()).toBe("The Window");
    other.focus();
    expect(menu(other, "historyUndo")).toBe(false);
    other.remove();
  });

  it("takes back only what he typed since he came back, however quick he was", async () => {
    await openApp();
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
    const second = document.body.appendChild(document.createElement("textarea"));
    await userEvent.type(box, "cat");
    second.focus();
    box.focus();
    await userEvent.keyboard("s");
    press(box);
    expect(box.value).toBe("cat");
    press(box);
    expect(box.value).toBe("");
    second.remove();
  });

  it("takes back what he typed after a pause by itself", async () => {
    await openApp();
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
    await userEvent.type(box, "cat");
    vi.advanceTimersByTime(1000);
    await userEvent.keyboard("nap");
    press(box);
    expect(box.value).toBe("cat");
    press(box);
    expect(box.value).toBe("");
  });

  it("still takes back the typing in a field he came back to from another", async () => {
    await openApp();
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
    rename();
    const other = document.body.appendChild(document.createElement("div"));
    other.dataset.ownUndo = "";
    const second = other.appendChild(document.createElement("textarea"));
    await userEvent.type(box, "First");
    await userEvent.type(second, "Newer");
    box.focus();
    press(box);
    expect([box.value, second.value, title()]).toEqual(["", "Newer", "The Door"]);
    press(box);
    expect([second.value, title()]).toEqual(["Newer", "The Window"]);
    other.remove();
  });

  it("belongs to the words until they are captured, then to the capture", async () => {
    await openApp();
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
    await userEvent.type(box, "First{Enter}");
    await userEvent.type(box, "Sec");
    press(box);
    expect(box.value).toBe("");
    expect(store.list("project")).toHaveLength(2);
    await userEvent.type(box, "Second{Enter}");
    press(box);
    expect(store.list("project").map(({ data }) => data.title).sort()).toEqual(["First", "The Window"]);
  });
});

describe("a project", () => {
  it("edits a line in place, and Cmd+Z in the field takes it back", async () => {
    await openApp();
    act(() => go(projectHref(PROJECT)));
    const line = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Line" });
    await userEvent.type(line, " Twice.");
    expect(store.get("beat", "b1")?.data.line).toBe("The tree you rode your bike into. Twice.");
    const undo = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, metaKey: true, bubbles: true });
    // Both platforms' keys, less the one this test is not running on.
    Object.defineProperty(undo, /Mac/.test(navigator.userAgent) ? "ctrlKey" : "metaKey", { value: false });
    act(() => void line.dispatchEvent(undo));
    expect(line.value).toBe("The tree you rode your bike into.");
  });

  it("says so when it is gone, and opens the first room when the address names one that does not exist", async () => {
    await openApp();
    act(() => go(projectHref("nope")));
    expect(await screen.findByText(/not on the shelf/)).toBeDefined();
    act(() => go(projectHref(PROJECT, {}, "holodeck")));
    expect(await screen.findByRole("textbox", { name: "Line" })).toBeDefined();
    expect(screen.getByRole("link", { name: "Script" }).getAttribute("aria-current")).toBe("page");
  });
});

describe("Cmd+K", () => {
  it("finds a line and opens its scene", async () => {
    await openApp();
    act(() => (document.querySelector(".rail button") as HTMLButtonElement).click());
    await userEvent.type(await screen.findByRole("combobox"), "bike");
    const row = await screen.findByRole("option", { name: /rode your bike/ });
    await userEvent.click(row);
    await waitFor(() => expect(parsePlace(location.href)).toMatchObject({ id: PROJECT, at: { scene: "s1", beat: "b1" } }));
  });

  it("finds nothing in a film he deleted", async () => {
    await openApp();
    act(() => void store.change("Delete film", (tx) => tx.delete(PROJECT)));
    expect(allFinders().flatMap(({ find }) => find("tree", store))).toEqual([]);
  });

  it("ranks starts of words over middles and requires every word", () => {
    expect(score("tree", "The tree")).toBeGreaterThan(score("tree", "Streetlight"));
    expect(score("tree bike", "The tree")).toBe(0);
    expect(excerpt("Hey dude, I am in the park and I just walked past the tree", "tree")).toMatch(/^….*tree$/);
  });
});

describe("keys", () => {
  it("belong to whatever holds them, and come back when it lets go", async () => {
    const ran: string[] = [];
    const command = (id: string, group: string, keys: string) => ({ id, title: id, group, keys, run: () => void ran.push(id) });
    const forget = registerCommands([command("mine", "Show", "b"), command("other", "Studio", "g"), command("over", "Studio", "b")]);
    const stop = listenForKeys();
    function Holder({ group, active }: { group: string; active: boolean }) {
      useOnlyKeysOf(group, active);
      return null;
    }
    const page = render(<Holder group="Show" active />);
    const press = (key: string) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    };
    // What another command would have done is stopped too, not left to the browser.
    expect([press("b"), press("g"), press("q")]).toEqual([true, true, false]);
    expect(ran).toEqual(["mine"]);
    page.rerender(<Holder group="Show" active={false} />);
    press("g");
    press("b");
    expect(ran).toEqual(["mine", "other", "over"]);
    stop();
    forget();
  });

  it("leaves letters to the text while the director types", async () => {
    let runs = 0;
    const remove = registerCommands([{ id: "t", title: "Test", group: "Test", keys: "n", run: () => (runs += 1) }]);
    await openApp();
    await userEvent.type(await screen.findByRole("textbox", { name: "A new idea" }), "nnn");
    expect(runs).toBe(0);
    act(() => (document.activeElement as HTMLElement).blur());
    await userEvent.keyboard("n");
    expect(runs).toBe(1);
    remove();
  });
});

describe("two commands on one key", () => {
  it("gives it to the room, even when the player registered later", () => {
    const run = () => undefined;
    const room = { id: "room", title: "Set scene to Open", group: "Scenes", keys: "o", wins: true, run };
    const player = { id: "player", title: "Play up to here", group: "Playback", keys: ["o", "p"], run };
    expect(holderOf("o", [room, player])).toBe(room);
    expect(holderOf("p", [room, player])).toBe(player);
    expect(holderOf("o", [{ ...room, wins: false }, player])).toBe(player);
  });
});

describe("addresses", () => {
  it("keeps the exact spot in the URL", () => {
    const href = "/p/p1/rough-cut?scene=s1&f=48";
    const place = parsePlace(href);
    expect(place).toEqual({ kind: "project", id: "p1", room: "rough-cut", at: { scene: "s1", f: 48 } });
    expect(hrefOf(place)).toBe(href);
    expect(parsePlace("/p/p1?f=-3")).toMatchObject({ at: {} });
  });

  it("opens a link from another app, with a time in seconds", () => {
    const place = parsePlace("/project/p1/scene/s1?t=2.5");
    expect(place).toEqual({ kind: "project", id: "p1", room: null, at: { scene: "s1", t: 2.5 } });
    expect(hrefOf(place)).toBe("/p/p1?scene=s1");
    expect(parsePlace("/project/p1")).toEqual({ kind: "project", id: "p1", room: null, at: {} });
    expect(parsePlace("/project/p1/scene/s1?t=soon")).toMatchObject({ at: { scene: "s1" } });
  });

  it("falls back to the first room a project has", () => {
    const load = () => Promise.reject(new Error("unused"));
    const rooms: Room[] = [
      { id: "write", label: "Write", for: ["commercial"], layout: "beside", load },
      { id: "captions", label: "Captions", for: ["meme"], layout: "under", load },
    ];
    expect(roomIn("commercial", "captions", rooms)?.id).toBe("write");
    expect(roomIn("meme", "captions", rooms)?.id).toBe("captions");
    expect(roomIn("image", null, rooms)).toBeNull();
  });
});

it("opens Settings from the rail, and the key he picks there is the one he talks with", async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  await openApp();
  act(() => go("/"));
  await userEvent.click(screen.getByRole("button", { name: "Settings, theme and keys" }));
  await userEvent.click(screen.getByRole("menuitem", { name: "Settings", hidden: true }));
  // The talk key is in Voice control, in a row that opens.
  await userEvent.click(await screen.findByRole("button", { name: /^Voice control/ }));
  await userEvent.click(screen.getByRole("button", { name: /^Talk key/ }));
  await userEvent.click(await screen.findByRole("radio", { name: /Control|^Ctrl/ }));
  expect(here()).toMatchObject({ kind: "page", page: "settings" });
  const { result } = renderHook(useTalkKeyName);
  expect(result.current).toBe("ctrl");
  act(() => store.settings.change({ talkKey: "alt" }));
  await waitFor(() => expect(result.current).toBe("alt"));
});
