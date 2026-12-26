import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import BoardRoom from "../board/BoardRoom";
import { listenForKeys } from "../shell/commands";
import { LostWords } from "../shell/LostWords";
import { go, here } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { beatsOf, scenesOf } from "../story/read";
import { addFirstShots } from "../story/shots";
import { openFilm, PROJECT, type SceneSketch, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { saveDraft } from "./drafts";
import WriteRoom from "./WriteRoom";

let store: Store;
let studio: FakeStudio;
let stopKeys: () => void;

beforeEach(() => {
  localStorage.clear();
  // jsdom has no layout, so everything counts as on screen.
  Object.defineProperty(HTMLElement.prototype, "offsetParent", { configurable: true, get: () => document.body });
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  stopKeys = listenForKeys();
});

afterEach(() => {
  cleanup();
  stopKeys();
  store.close();
});

async function show(room: "script" | "rough-cut", scenes: readonly SceneSketch[], at = ""): Promise<void> {
  ({ store, studio } = await openFilm(scenes));
  go(`/p/${PROJECT}/${room}${at}`);
  const Room = room === "script" ? WriteRoom : BoardRoom;
  render(
    <StoreProvider store={store}>
      <Room projectId={PROJECT} />
    </StoreProvider>,
  );
}

const script = () =>
  scenesOf(store, PROJECT).map((scene) => [
    scene.data.title,
    ...beatsOf(store, scene).map(({ data }) => [data.speaker, data.action, data.line].filter(Boolean).join(": ")),
  ]);
/** Where a click after the last word would put the caret. */
const atEnd = (field: HTMLTextAreaElement | undefined) =>
  act(() => {
    field?.focus();
    field?.setSelectionRange(field.value.length, field.value.length);
  });
const lines = () => screen.getAllByRole<HTMLTextAreaElement>("textbox", { name: "Line" });
const drafts = () => Object.entries({ ...localStorage }).filter(([key]) => key.startsWith("alm.line-draft"));
const spot = () => {
  const place = here();
  return place.kind === "project" ? place.at : {};
};

/** Somebody else changes a line. */
const crewWrites = async (id: string, patch: Record<string, string>) => {
  const rev = studio.entities.get(id)?.rev ?? 0;
  await act(async () => void (await studio.write({ label: "Punch up", ops: [{ op: "patch", id, baseRev: rev, patch }] })));
  await waitFor(() => expect(store.replica.serverCopy(id)?.data).toMatchObject(patch));
};

const FILM: SceneSketch[] = [
  { id: "s1", title: "The kitchen", beats: [{ id: "b1", speaker: "Gail", line: "Is it ready?" }, { id: "b2", speaker: "Bruno", line: "The Department says no." }] },
  { id: "s2", title: "The bar", status: "approved", beats: [{ id: "b3", line: "Call the Department." }] },
  { id: "s3", title: "The street", beats: [{ id: "b4", line: "It rains." }] },
];

describe("writing", () => {
  it("starts from a blank page and makes speakers, lines and scenes with Return", async () => {
    await show("script", []);
    await userEvent.type(await screen.findByRole("textbox", { name: "First line" }), "GAIL: Hello.");
    await userEvent.keyboard("{Enter}BRUNO: Hi.{Enter}ga{Tab}Bye.{Enter}{Enter}The bar{Enter}One.");
    expect(script()).toEqual([["", "GAIL: Hello.", "BRUNO: Hi.", "GAIL: Bye."], ["The bar", "One."]]);
  });

  it("waits for a word that is still being composed", async () => {
    await show("script", []);
    const first = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "First line" });
    fireEvent.compositionStart(first);
    fireEvent.input(first, { target: { value: "に" }, isComposing: true });
    expect(script()).toEqual([]);
    expect(first.isConnected).toBe(true);
    first.value = "日本";
    fireEvent.compositionEnd(first);
    expect(script()).toEqual([["", "日本"]]);
  });

  it("clears the speaker, then joins the line above, with Backspace at the start", async () => {
    await show("script", FILM);
    const second = lines()[1];
    act(() => {
      second?.focus();
      second?.setSelectionRange(0, 0);
    });
    await userEvent.keyboard("{Backspace}");
    expect(script()[0]).toEqual(["The kitchen", "Gail: Is it ready?", "The Department says no."]);
    await userEvent.keyboard("{Backspace}Really? ");
    expect(script()[0]).toEqual(["The kitchen", "Gail: Is it ready? Really? The Department says no."]);
  });

  it("moves between fields as one page, and the stage follows", async () => {
    await show("script", FILM);
    act(() => lines()[1]?.focus());
    expect(spot()).toMatchObject({ scene: "s1", beat: "b2" });
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getAllByRole("textbox", { name: "Scene heading" })[1]);
    expect(spot()).toMatchObject({ scene: "s2" });
    expect(spot().beat).toBeUndefined();
  });

  it("never types into an approved scene until it is unlocked", async () => {
    await show("script", FILM);
    const locked = screen.getByDisplayValue<HTMLTextAreaElement>("Call the Department.");
    atEnd(locked);
    await userEvent.keyboard("x{Backspace}");
    expect(locked.value).toBe("Call the Department.");
    await userEvent.keyboard("{Enter}");
    expect(store.get("scene", "s2")?.data.status).toBe("revise");
    await userEvent.keyboard(" Now.");
    expect(store.get("beat", "b3")?.data.line).toBe("Call the Department. Now.");
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("pastes a script as one step", async () => {
    await show("script", FILM);
    const last = screen.getByDisplayValue<HTMLTextAreaElement>("It rains.");
    atEnd(last);
    await userEvent.paste("GAIL: One.\nPERCY: Two.\n\n# The end\n\nThey leave.");
    expect(script().slice(2)).toEqual([["The street", "It rains.", "Gail: One.", "PERCY: Two."], ["The end", "They leave."]]);
    act(() => void store.undo());
    expect(script().slice(2)).toEqual([["The street", "It rains."]]);
  });

  it("starts a new line with Shift and Return too, and never puts two lines in one", async () => {
    await show("script", []);
    await userEvent.type(await screen.findByRole("textbox", { name: "First line" }), "GAIL: Hello.");
    await userEvent.keyboard("{Shift>}{Enter}{Enter}{/Shift}BRUNO: Hi.{Shift>}{Enter}{/Shift}gail: Bye.");
    expect(script()).toEqual([["", "GAIL: Hello.", "BRUNO: Hi.", "GAIL: Bye."]]);
  });

  it("leaves the first line with who says it and what they do, when more is dictated after it", async () => {
    await show("script", [{ id: "s1", beats: [{ id: "b1", speaker: "Host", action: "Smiles.", line: "Hello." }] }]);
    const [field] = lines();
    if (field) fireEvent.input(field, { target: { value: "Hello.\nPercy: Hi." } });
    expect(script()).toEqual([["", "Host: Smiles.: Hello.", "Percy: Hi."]]);
    expect(store.get("beat", "b1")?.data.line).toBe("Hello.");
    act(() => void store.undo());
    expect(script()).toEqual([["", "Host: Smiles.: Hello."]]);
  });

  it("keeps the line breaks of words on screen", async () => {
    await show("script", [{ id: "s1", beats: [{ id: "b1", speaker: "On screen", line: "No feeds." }] }]);
    atEnd(lines()[0]);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}No likes.");
    expect(script()).toEqual([["", "On screen: No feeds.\nNo likes."]]);
  });

  it("reads a script that is dictated or dropped in, like one that is pasted", async () => {
    await show("script", []);
    const first = await screen.findByRole("textbox", { name: "First line" });
    fireEvent.input(first, { target: { value: "Host: How does it work?\nPercy: You press it.\npercy: Then you talk." } });
    expect(script()).toEqual([["", "Host: How does it work?", "Percy: You press it.", "Percy: Then you talk."]]);
    atEnd(lines().at(-1));
    const last = lines().at(-1);
    if (last) fireEvent.input(last, { target: { value: "Then you talk.\nHost: And the feed?\nPercy: No feed." } });
    expect(script()).toEqual([["", "Host: How does it work?", "Percy: You press it.", "Percy: Then you talk.", "Host: And the feed?", "Percy: No feed."]]);
  });

  it.each(["script", "rough-cut"] as const)("offers to break a whole script in one scene into scenes, in %s", async (room) => {
    const typed = Array.from({ length: 8 }, (_, at) => `Host: Question ${at}?`).join("\n");
    await show(room, [{ id: "s1", beats: [{ id: "b1", line: typed }] }]);
    await userEvent.click(await screen.findByRole("button", { name: "Break it into scenes" }));
    await waitFor(() => expect([...studio.entities.values()].flatMap((one) => (one.kind === "job" ? [one.data.input] : []))).toEqual([{ from: "script" }]));
    expect(screen.queryByRole("button", { name: "Break it into scenes" })).toBeNull();
    const job = [...studio.entities.values()].find(({ kind }) => kind === "job");
    await act(async () => void (await studio.write({ label: "Failed", ops: [{ op: "patch", id: job?.id ?? "", baseRev: job?.rev ?? 0, patch: { status: "failed", error: "Claude has used up its subscription for now." } }] })));
    expect(await screen.findByText("Claude has used up its subscription for now.")).toBeDefined();
    expect(screen.getByRole("button", { name: "Break it into scenes" })).toBeDefined();
  });

  it("does not offer it for a short scene, or for scenes he has already made", async () => {
    await show("rough-cut", FILM);
    expect(await screen.findByRole("button", { name: "New scene" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Break it into scenes" })).toBeNull();
  });

  it("tries other lines in place, and keeps the one that was there", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}");
    await userEvent.keyboard("Is anything ready?");
    expect(store.get("beat", "b1")?.data.line).toBe("Is it ready?");
    expect(document.querySelector(".ways-line")?.textContent).toBe("Is anything ready?");
    await userEvent.keyboard("{Enter}");
    expect(store.get("beat", "b1")?.data).toMatchObject({ line: "Is anything ready?", alternates: [{ text: "Is it ready?" }, { text: "Is anything ready?" }] });
  });

  it("shows the line in the script once, above the others", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}First.{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(lines()[0]));
    await userEvent.keyboard("{Tab}");
    expect(document.querySelector(".ways-line")?.textContent).toBe("First.");
    expect([...document.querySelectorAll(".ways li > button:first-child")].map((each) => each.textContent)).toEqual(["Is it ready?"]);
    await userEvent.keyboard("{ArrowUp}");
    expect(document.querySelector(".ways-line")?.textContent).toBe("Is it ready?");
    await userEvent.keyboard("{ArrowDown}");
    expect(document.querySelector(".ways-line")?.textContent).toBe("First.");
  });

  it("keeps a typed line when he backs out of the list", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}Is any{Escape}");
    expect(store.get("beat", "b1")?.data).toMatchObject({ line: "Is it ready?", alternates: [{ text: "Is it ready?" }, { text: "Is any" }] });
  });

  it("keeps a typed line when the arrows move on to another", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}Is any ready?{ArrowUp}{Escape}");
    expect(store.get("beat", "b1")?.data).toMatchObject({ line: "Is it ready?", alternates: [{ text: "Is it ready?" }, { text: "Is any ready?" }] });
  });

  it("keeps a typed line when he presses another one instead", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}Try this.{Enter}");
    // The caret goes back to the line on the next frame.
    await waitFor(() => expect(document.activeElement).toBe(lines()[0]));
    await userEvent.keyboard("{Tab}Or that.");
    await userEvent.click(await screen.findByRole("button", { name: "Is it ready?" }));
    expect(store.get("beat", "b1")?.data.line).toBe("Is it ready?");
    expect(store.get("beat", "b1")?.data.alternates.map(({ text }) => text)).toEqual(["Is it ready?", "Try this.", "Or that."]);
  });

  it("puts a new line in place of the chosen words", async () => {
    await show("script", FILM);
    act(() => {
      lines()[0]?.focus();
      lines()[0]?.setSelectionRange(3, 5);
    });
    await userEvent.keyboard("{Enter}");
    expect(script()[0]).toEqual(["The kitchen", "Gail: Is", "Gail: ready?", "Bruno: The Department says no."]);
  });

  it("keeps an idea when he goes on to say why another line was passed on", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}First.{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(lines()[0]));
    await userEvent.keyboard("{Tab}Second");
    await userEvent.click(screen.getByRole("textbox", { name: "Why not “Is it ready?”" }));
    await userEvent.keyboard("Too slow{Enter}");
    expect(store.get("beat", "b1")?.data.alternates).toMatchObject([{ text: "Is it ready?", why: "Too slow" }, { text: "First." }, { text: "Second" }]);
  });

  it("finds a half typed idea again after a crash", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}Is any");
    // The page goes away before anything can tidy up, so this is all that is left of it.
    const left = drafts();
    cleanup();
    store.close();
    for (const [key, text] of left) localStorage.setItem(key, text);
    await show("script", FILM);
    await waitFor(() => expect(store.get("beat", "b1")?.data.alternates.map(({ text }) => text)).toEqual(["Is it ready?", "Is any"]));
    expect(store.get("beat", "b1")?.data.line).toBe("Is it ready?");
    expect(drafts()).toEqual([]);
  });

  const twoWays = async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}First.{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(lines()[0]));
    await userEvent.keyboard("{Tab}Second.{Enter}");
    await waitFor(() => expect(document.activeElement).toBe(lines()[0]));
    await userEvent.keyboard("{Tab}");
  };
  const whys = () => Object.fromEntries(store.get("beat", "b1")?.data.alternates.map(({ text, why }) => [text, why]) ?? []);

  it("keeps a half typed reason when he takes another line instead", async () => {
    await twoWays();
    await userEvent.click(screen.getByRole("textbox", { name: "Why not “Is it ready?”" }));
    await userEvent.keyboard("Too slow");
    await userEvent.click(screen.getByRole("button", { name: "First." }));
    expect(store.get("beat", "b1")?.data.line).toBe("First.");
    expect(whys()).toMatchObject({ "Is it ready?": "Too slow" });
  });

  it("keeps a half typed reason when the line moves to another scene, or the page goes away", async () => {
    await twoWays();
    await userEvent.click(screen.getByRole("textbox", { name: "Why not “Is it ready?”" }));
    await userEvent.keyboard("Too");
    await crewWrites("b1", { sceneId: "s3" });
    await waitFor(() => expect(whys()).toMatchObject({ "Is it ready?": "Too" }));
  });

  it("does not write one line's idea over another's that has nowhere to go yet", async () => {
    await show("script", [...FILM, { id: "s9", beats: [{ id: "b9", line: "Far away." }] }]);
    // Left behind by a crash, for a film this device has not fetched again yet.
    saveDraft({ beatId: "elsewhere", text: "Said on the train" });
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}Is any{Escape}");
    expect(Object.values({ ...localStorage }).join()).toContain("Said on the train");
  });

  it("changes a word everywhere, and shows what would change first", async () => {
    await show("script", FILM);
    const mac = /Mac/.test(navigator.userAgent);
    fireEvent.keyDown(window, { key: "f", shiftKey: true, metaKey: mac, ctrlKey: !mac });
    const panel = await screen.findByRole("region", { name: "Find and replace" });
    await userEvent.type(within(panel).getByRole("textbox", { name: "Find" }), "department");
    await userEvent.type(within(panel).getByRole("textbox", { name: "Change to" }), "Bureau");
    expect(await within(panel).findByText("1 in 1 scene")).toBeDefined();
    await userEvent.click(within(panel).getByRole("checkbox", { name: /1 more in approved scenes/ }));
    await userEvent.click(within(panel).getByRole("button", { name: /Change 2/ }));
    expect(script().slice(0, 2)).toEqual([["The kitchen", "Gail: Is it ready?", "Bruno: The Bureau says no."], ["The bar", "Call the Bureau."]]);
    act(() => void store.undo());
    expect(store.get("scene", "s2")?.data.status).toBe("approved");
  });
});

describe("when somebody else changes the line he is in", () => {
  const caretIn = (field: HTMLTextAreaElement | undefined, at: number) =>
    act(() => {
      field?.focus();
      field?.setSelectionRange(at, at);
    });
  const both = () => screen.queryByRole("group", { name: "Two versions of this text" });
  const CREW = "Completely different agent line";

  it.each<[string, number, () => Promise<unknown>]>([
    ["Return in the middle", 3, () => userEvent.keyboard("{Enter}")],
    ["a pasted script", 3, () => userEvent.paste("GAIL: One.\nPERCY: Two.")],
    ["Backspace at the start", 0, () => userEvent.keyboard("{Backspace}")],
    ["Delete at the end", 9, () => userEvent.keyboard("{Delete}")],
  ])("%s changes nothing, and asks which words he wants", async (_, at, press) => {
    await show("script", [{ id: "s1", title: "The kitchen", beats: [{ id: "b0", line: "Before." }, { id: "b1", line: "It rains." }, { id: "b2", line: "After." }] }]);
    const field = lines()[1];
    caretIn(field, at);
    await crewWrites("b1", { line: CREW });
    expect(field?.value).toBe("It rains.");
    await press();
    expect(beatsOf(store, store.get("scene", "s1")!).map(({ id }) => id)).toEqual(["b0", "b1", "b2"]);
    expect(field?.value).toBe("It rains.");
    expect(both()?.textContent).toContain(CREW);
    // Pressing it again before he has chosen still changes nothing.
    await press();
    expect(lines().map(({ value }) => value)).toEqual(["Before.", "It rains.", "After."]);
    await userEvent.click(within(both()!).getByRole("button", { name: "Keep mine" }));
    await settled(store);
    expect(script()).toEqual([["The kitchen", "Before.", "It rains.", "After."]]);
    expect(both()).toBeNull();
  });

  it("dictated lines stay in the field he is in, beside the other words, until he has chosen", async () => {
    await show("script", [{ id: "s1", title: "The kitchen", beats: [{ id: "b1", line: "It rains." }] }]);
    const [field] = lines();
    caretIn(field, 9);
    await crewWrites("b1", { line: CREW });
    const dictated = "It rains.\nGail: Again?";
    if (field) fireEvent.input(field, { target: { value: dictated } });
    expect(beatsOf(store, store.get("scene", "s1")!)).toHaveLength(1);
    expect(field?.value).toBe(dictated);
    await waitFor(() => expect(both()?.textContent).toContain(CREW));
    await userEvent.click(within(both()!).getByRole("button", { name: "Keep mine" }));
    await settled(store);
    expect(store.get("beat", "b1")?.data.line).toBe(dictated);
  });

  /** He joins two lines here while the studio is away, and writes in them in another window. */
  const joinApart = async (elsewhere: Record<string, string>) => {
    await show("script", [{ id: "s1", title: "The kitchen", beats: [{ id: "b0", line: "Before." }, { id: "b1", line: "It rains." }] }]);
    render(<StoreProvider store={store}><LostWords /></StoreProvider>);
    studio.isDown = true;
    caretIn(lines()[1], 0);
    await userEvent.keyboard("{Backspace}");
    for (const [id, line] of Object.entries(elsewhere)) await studio.write({ label: "Edit line", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: { line } }] });
    studio.isDown = false;
    await act(async () => void window.dispatchEvent(new Event("online")));
  };

  it("says which words go with the second line when he keeps his join", async () => {
    await joinApart({ b1: "It pours, Gail." });
    const question = await screen.findByRole("alertdialog");
    expect(question.textContent).toContain("Before. It rains.");
    expect(question.textContent).toContain("Keep mine also removes “It pours, Gail.”");
    await userEvent.click(within(question).getByRole("button", { name: "Keep mine" }));
    await settled(store);
    expect(script()).toEqual([["The kitchen", "Before. It rains."]]);
  });

  it("says it under the line too, when the first one changed as well", async () => {
    await joinApart({ b0: "Long before.", b1: "It pours, Gail." });
    await waitFor(() => expect(both()).not.toBeNull());
    expect(both()?.textContent).toContain("Long before.");
    expect(both()?.textContent).toContain("Keep mine also removes “It pours, Gail.”");
  });

  it("says nothing when only the first line changed, or the join has the words anyway", async () => {
    await joinApart({ b0: "Long before.", b1: "It rains" });
    await waitFor(() => expect(both()).not.toBeNull());
    expect(both()?.textContent).not.toContain("also removes");
  });

  it("cuts his words once he has chosen them", async () => {
    await show("script", FILM);
    caretIn(lines()[0], 5);
    await crewWrites("b1", { line: CREW });
    await userEvent.keyboard("{Enter}");
    await userEvent.click(within(both()!).getByRole("button", { name: "Keep mine" }));
    caretIn(lines()[0], 5);
    await userEvent.keyboard("{Enter}");
    expect(script()[0]?.slice(1, 3)).toEqual(["Gail: Is it", "Gail: ready?"]);
  });

  it("keeps the line when the crew emptied it, whatever Return would do to an empty one", async () => {
    await show("script", [{ id: "s1", title: "The kitchen", beats: [{ id: "b0", line: "Before." }, { id: "b1", line: "It rains." }] }]);
    caretIn(lines()[1], 9);
    await crewWrites("b1", { line: "" });
    await userEvent.keyboard("{Enter}");
    expect(scenesOf(store, PROJECT)).toHaveLength(1);
    expect(store.get("beat", "b1")?.data.line).toBe("It rains.");
  });

  it("never joins a scene by a heading he is not looking at", async () => {
    await show("script", FILM.map((scene) => ({ ...scene, status: "open" as const })));
    const heading = screen.getAllByRole<HTMLTextAreaElement>("textbox", { name: "Scene heading" })[1];
    caretIn(heading, 0);
    await crewWrites("s2", { title: "The pub" });
    await userEvent.keyboard("{Backspace}");
    expect(scenesOf(store, PROJECT)).toHaveLength(3);
    expect(both()?.textContent).toContain("The pub");
  });

  it("does not take the press on a choice for leaving the field", async () => {
    await show("script", FILM);
    caretIn(lines()[0], 5);
    await crewWrites("b1", { line: CREW });
    await userEvent.keyboard("{Enter}");
    // False means the browser's own answer to the press, which is to move the focus, does not happen.
    expect(fireEvent.mouseDown(within(both()!).getByRole("button", { name: "Keep mine" }))).toBe(false);
    expect(fireEvent.mouseDown(within(both()!).getByRole("button", { name: "Use this one" }))).toBe(false);
  });

  it("keeps the list open and every key when the line is deleted under an idea", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}Is any");
    await act(async () => void (await studio.write({ label: "Cut", ops: [{ op: "delete", id: "b1", baseRev: studio.entities.get("b1")?.rev ?? 0 }] })));
    await waitFor(() => expect(store.replica.serverCopy("b1")?.deleted).toBe(true));
    const entry = screen.getByRole<HTMLInputElement>("textbox", { name: "Another way to say it" });
    expect(document.activeElement).toBe(entry);
    await userEvent.keyboard("body ready?");
    expect(entry.value).toBe("Is anybody ready?");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(store.lostEdits().flatMap((lost) => lost.words)).toContain("Is anybody ready?"));
    await act(() => store.bringBack(store.lostEdits()[0]?.changeId ?? ""));
    await settled(store);
    expect(studio.entities.get("b1")).toMatchObject({ deleted: false, data: { alternates: [{ text: "Is it ready?" }, { text: "Is anybody ready?" }] } });
    expect(drafts()).toEqual([]);
  });

  it("puts a half typed idea away when the line moves to another scene", async () => {
    await show("script", FILM);
    act(() => lines()[0]?.focus());
    await userEvent.keyboard("{Tab}Is any");
    await crewWrites("b1", { sceneId: "s3" });
    await waitFor(() => expect(store.get("beat", "b1")?.data.alternates.map(({ text }) => text)).toContain("Is any"));
    expect(drafts()).toEqual([]);
  });
});

describe("who says a line", () => {
  const FACE = { description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" as const };
  const speakers = () => screen.getAllByRole<HTMLTextAreaElement>("textbox", { name: "Speaker" });
  const said = (id: string) => {
    const { speaker, characterId } = store.get("beat", id)?.data ?? {};
    return [speaker, characterId];
  };
  async function showCast(): Promise<void> {
    await show("script", [{ id: "s1", title: "The kitchen", beats: [{ id: "b1", speaker: "Gail", characterId: "gail", line: "Is it ready?" }, { id: "b2", line: "No." }] }]);
    act(() => {
      store.change("Cast", (tx) => {
        for (const name of ["Gail", "Bruno"]) tx.create("character", { id: name.toLowerCase(), projectId: PROJECT, data: { name, ...FACE } });
      });
    });
  }

  it("follows the name he typed when he clicks away", async () => {
    await showCast();
    await userEvent.clear(speakers()[0]!);
    await userEvent.type(speakers()[0]!, "BRUNO");
    act(() => lines()[1]?.focus());
    expect(said("b1")).toEqual(["Bruno", "bruno"]);
  });

  it("goes back to the old name and the old character with the same Cmd+Z", async () => {
    await showCast();
    act(() => speakers()[0]?.focus());
    // In one go. A slow machine would make a pause between clearing and typing, and that ends a step.
    fireEvent.input(speakers()[0]!, { target: { value: "Bruno" } });
    act(() => lines()[1]?.focus());
    expect(said("b1")).toEqual(["Bruno", "bruno"]);
    act(() => void store.undo());
    expect(said("b1")).toEqual(["Gail", "gail"]);
  });

  it("is nobody in the cast when the name is new", async () => {
    await showCast();
    await userEvent.clear(speakers()[0]!);
    await userEvent.type(speakers()[0]!, "A waiter");
    act(() => lines()[1]?.focus());
    expect(said("b1")).toEqual(["A waiter", undefined]);
  });

  it("keeps a name of its own for somebody in the cast when he only walks through", async () => {
    await showCast();
    act(() => void store.change("Off screen", (tx) => tx.patch("beat", "b1", { speaker: "Gail (off screen)" })));
    act(() => speakers()[0]?.focus());
    act(() => lines()[1]?.focus());
    expect(said("b1")).toEqual(["Gail (off screen)", "gail"]);
  });

  it("leaves the arrows and Return to a name that is still being composed", async () => {
    await showCast();
    const field = speakers()[1]!;
    act(() => field.focus());
    fireEvent.input(field, { target: { value: "ga" }, isComposing: true });
    expect(await screen.findByRole("listbox", { name: "Speakers" })).toBeDefined();
    // True means nobody took the key from the input method.
    for (const key of ["ArrowDown", "Enter"]) expect(fireEvent.keyDown(field, { key, isComposing: true })).toBe(true);
    expect(document.activeElement).toBe(field);
  });
});

it("leaves the arrows to an idea that is still being composed", async () => {
  await show("script", FILM);
  act(() => lines()[0]?.focus());
  await userEvent.keyboard("{Tab}Is any");
  const entry = screen.getByRole<HTMLInputElement>("textbox", { name: "Another way to say it" });
  expect(fireEvent.keyDown(entry, { key: "ArrowUp", isComposing: true })).toBe(true);
  expect(entry.value).toBe("Is any");
});

describe("the wall", () => {
  const card = (id: string) => document.querySelector<HTMLElement>(`[data-card="${id}"]`);

  it("offers who is in a shot as soon as there is a cast, and stops when it is undone", async () => {
    await show("rough-cut", FILM, "?view=shots");
    act(() => addFirstShots(store, ["s1"]));
    act(() => store.change("Add a character", (tx) => tx.create("character", { projectId: null, data: { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" } })));
    await waitFor(() => expect(document.querySelectorAll(".shot-people")).not.toHaveLength(0));
    act(() => void store.undo());
    await waitFor(() => expect(document.querySelectorAll(".shot-people")).toHaveLength(0));
  });

  it("does not offer to delete a shot of an approved scene, because its picture would go", async () => {
    await show("rough-cut", FILM, "?view=shots");
    act(() => addFirstShots(store, ["s1", "s2"]));
    const row = (id: string) => within(screen.getByRole("region", { name: id }));
    await waitFor(() => expect(row("The kitchen").queryByRole("button", { name: "Delete shot" })).not.toBeNull());
    expect(row("The bar").queryByRole("button", { name: "Delete shot" })).toBeNull();
    await userEvent.click(row("The kitchen").getByRole("button", { name: "Delete shot" }));
    expect(store.list("shot", PROJECT).map(({ data }) => data.sceneId)).toEqual(["s2"]);
  });

  it("marks the card in focus with one key, or all the chosen ones", async () => {
    await show("rough-cut", FILM);
    act(() => card("s1")?.focus());
    await userEvent.keyboard("a");
    expect(store.get("scene", "s1")?.data.status).toBe("approved");
    await userEvent.keyboard("x{ArrowRight}{ArrowRight}xr");
    expect(["s1", "s2", "s3"].map((id) => store.get("scene", id)?.data.status)).toEqual(["revise", "approved", "revise"]);
  });

  it("goes to a scene by its number, and Shift adds to what is already chosen", async () => {
    await show("rough-cut", [...FILM, { id: "s4", title: "Four" }, { id: "s5", title: "Five" }]);
    await userEvent.keyboard("1x3x{Shift>}{ArrowRight}{/Shift}r");
    expect(["s1", "s2", "s3", "s4", "s5"].map((id) => store.get("scene", id)?.data.status)).toEqual(["revise", "approved", "revise", "revise", "open"]);
  });

  it("moves every chosen card with one key, side by side", async () => {
    await show("rough-cut", FILM);
    await userEvent.keyboard("1x3x");
    const third = card("s3");
    if (third) fireEvent.keyDown(third, { key: "ArrowRight", altKey: true });
    expect(script().map(([title]) => title)).toEqual(["The kitchen", "The street", "The bar"]);
    if (third) fireEvent.keyDown(third, { key: "ArrowRight", altKey: true });
    expect(script().map(([title]) => title)).toEqual(["The bar", "The kitchen", "The street"]);
    act(() => void store.undo());
    expect(script().map(([title]) => title)).toEqual(["The kitchen", "The street", "The bar"]);
  });

  it("moves a card with Option and an arrow, approved ones too", async () => {
    await show("rough-cut", FILM);
    const second = card("s2");
    if (second) fireEvent.keyDown(second, { key: "ArrowRight", altKey: true });
    expect(script().map(([title]) => title)).toEqual(["The kitchen", "The street", "The bar"]);
    await settled(store);
    expect(store.notice).toBeNull();
  });

  it("opens a scene and comes back, and Escape in the words goes to their card", async () => {
    await show("rough-cut", FILM);
    act(() => card("s3")?.focus());
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await waitFor(() => expect(spot()).toMatchObject({ scene: "s3", open: "scene" }));
    await userEvent.keyboard("{Escape}");
    expect(spot().open).toBeUndefined();
    act(() => within(card("s3") ?? document.body).getByRole("textbox", { name: "Line" }).focus());
    await userEvent.keyboard("{Escape}");
    expect(document.activeElement).toBe(card("s3"));
  });

  it("shows the clip of a scene without a word", async () => {
    await show("rough-cut", [{ id: "s1", title: "The pot" }]);
    const assetId = studio.addMedia("pot.mp4", "video/mp4", "pot", { sha256: "pot", projectId: PROJECT });
    const shot = { sceneId: "s1", order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24, pickedTakeId: "t1" };
    const recipe = { provider: "upload", model: "", prompt: "", params: {}, referenceAssetIds: [] };
    await act(async () => void (await studio.write({ label: "Clip", ops: [
      { op: "patch", id: assetId, baseRev: 1, patch: { derived: { poster: "pot-poster" } } },
      { op: "create", kind: "shot", id: "shot", projectId: PROJECT, data: shot },
      { op: "create", kind: "take", id: "t1", projectId: PROJECT, data: { shotId: "shot", number: 1, assetId, recipe, status: "picked" } },
    ] })));
    await waitFor(() => expect(document.querySelector(".card-frame img")?.getAttribute("src")).toContain("pot-poster"));
  });

  it("keeps the second of two pictures dropped on one card", async () => {
    globalThis.URL.createObjectURL = () => "blob:picture";
    globalThis.URL.revokeObjectURL = () => undefined;
    await show("rough-cut", FILM);
    const target = card("s1");
    for (const name of ["first.png", "second.png"]) {
      const file = new File([name], name, { type: "image/png" });
      if (target) fireEvent.drop(target, { dataTransfer: { files: [file], types: ["Files"] } });
    }
    await waitFor(() => expect(store.uploads.incoming()).toHaveLength(0));
    await waitFor(() => expect(store.get("asset", store.get("scene", "s1")?.data.frameAssetId)?.data.name).toBe("second.png"));
  });

  it("shows a dropped picture before it is stored, then keeps it", async () => {
    globalThis.URL.createObjectURL = () => "blob:picture";
    globalThis.URL.revokeObjectURL = () => undefined;
    await show("rough-cut", FILM);
    const target = card("s1");
    const file = new File(["pixels"], "frame.png", { type: "image/png" });
    if (target) fireEvent.drop(target, { dataTransfer: { files: [file], types: ["Files"] } });
    await waitFor(() => expect(target?.querySelector("img")?.getAttribute("src")).toBe("blob:picture"));
    await waitFor(() => expect(store.get("scene", "s1")?.data.frameAssetId).toBeDefined());
    await waitFor(() => expect(target?.querySelector("img")?.getAttribute("src")).toMatch(/^\/media\//));
  });
});

it("puts a recording back with the words it says", async () => {
  await show("script", [{ id: "s1", beats: [{ id: "b1", line: "It is ten.", speaker: "Gail" }] }]);
  const assetId = studio.addMedia("gail.wav", "audio/wav", "gail", { sha256: "gail", projectId: PROJECT });
  await studio.write({ label: "Paid", ops: [
    { op: "patch", id: assetId, baseRev: 1, patch: { origin: "generated", durationMs: 1000 } },
    { op: "patch", id: "b1", baseRev: 1, patch: { voiceAssetId: assetId } },
    { op: "create", kind: "job", id: "g1", projectId: PROJECT, data: { type: "generate", input: { beatId: "b1", line: "It is ten." }, status: "succeeded", result: { assetId }, attempt: 1 } },
  ] });
  await waitFor(() => expect(store.get("beat", "b1")?.data.voiceAssetId).toBe(assetId));
  expect(screen.queryByText("Put it back")).toBeNull();
  // Emptied, with only its action left, is when he needs it most.
  act(() => {
    store.edit("beat", "b1", "action", "She looks up.");
    store.edit("beat", "b1", "line", "");
  });
  expect(await screen.findByText("Put it back")).toBeTruthy();
  act(() => store.edit("beat", "b1", "line", "It is eleven."));
  await userEvent.click(await screen.findByText("Put it back"));
  expect(store.get("beat", "b1")?.data).toMatchObject({ line: "It is ten.", voiceAssetId: assetId });
  expect(store.get("beat", "b1")?.data.alternates.map(({ text }) => text)).toContain("It is eleven.");
  expect(screen.queryByText("Put it back")).toBeNull();
});
