import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openMemos } from "../memo";
import type { openMicrophone } from "../memo/microphone";
import { RATE } from "../memo/sound";
import { type EntityOf, newId } from "../protocol";
import { listenForKeys } from "../shell/commands";
import { isMac } from "../ui/keys";
import { rememberTyping } from "../shell/typing";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { IdeaBox } from "./IdeaBox";
import { joinWords, movedPlace } from "../memo/spoken";

let studio: FakeStudio;
let store: Store;
let database: string;
let microphone: { hear: (samples: Int16Array<ArrayBuffer>) => void; stop: ReturnType<typeof vi.fn> } | undefined;
const closing: (() => void)[] = [];

const pretend: typeof openMicrophone = async ({ onSound }) => {
  const stop = vi.fn(() => (microphone = undefined));
  microphone = { hear: onSound, stop };
  return { stop };
};

async function openBox(autoFocus = true): Promise<void> {
  store = await Store.open({ database, api: new Api(studio.fetch) });
  store.start();
  await waitFor(() => expect(store.cursor).not.toBeNull());
  const stopMemos = await openMemos(store, database, pretend);
  render(<StoreProvider store={store}><IdeaBox autoFocus={autoFocus} /></StoreProvider>);
  closing.push(stopMemos, () => store.close());
}

beforeEach(() => {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {} });
  localStorage.clear();
  localStorage.setItem("alm.writers", "off");
  studio = new FakeStudio();
  database = newId();
  closing.push(listenForKeys(), rememberTyping());
});
afterEach(() => {
  cleanup();
  for (const close of closing.splice(0)) close();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
const press = () => userEvent.click(screen.getByRole("button", { name: "Talk" }));
const ideas = () => store.list("project").map(({ data }) => data);

/** He says something and pauses. */
function say(): void {
  const sound = Int16Array.from({ length: 3 * RATE }, (_, index) => (index < RATE ? 6000 * Math.sin(index / 9) : 0));
  act(() => {
    for (let at = 0; at < sound.length; at += 2000) microphone?.hear(sound.slice(at, at + 2000));
  });
}

/** The studio writes down the phrase that has waited longest. */
async function hears(text: string): Promise<void> {
  const next = () => [...studio.entities.values()].find((each): each is EntityOf<"job"> => each.kind === "job" && each.data.status === "queued" && each.data.type === "transcribe");
  await waitFor(() => expect(next()).toBeDefined());
  const job = next()!;
  await act(async () => void (await studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch: { status: "succeeded", result: { text } } }] })));
}

describe("talking to the idea box", () => {
  it("writes what he says where he would type it, and Return sends it", async () => {
    await openBox();
    await press();
    expect(box().placeholder).toBe("I’m listening.");
    expect(document.activeElement).toBe(box());
    say();
    await hears("it is a talk show.");
    await waitFor(() => expect(box().value).toBe("It is a talk show."));
    say();
    await hears("the guest is a kettle.");
    await waitFor(() => expect(box().value).toBe("It is a talk show. The guest is a kettle."));
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(ideas()).toHaveLength(1));
    expect(ideas()[0]).toMatchObject({ title: "It is a talk show", idea: "It is a talk show. The guest is a kettle." });
    expect(microphone).toBeUndefined();
    expect(box().value).toBe("");
  });

  it("waits for the last words after Return, because they may say what it is for", async () => {
    const data = { name: "Field Safety", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
    await studio.write({ label: "Seed", ops: [{ op: "create", kind: "brand", id: "field", projectId: null, data }] });
    localStorage.setItem("alm.writers", "on");
    await openBox();
    await press();
    say();
    await hears("A ladder that is perfect.");
    await waitFor(() => expect(box().value).toBe("A ladder that is perfect."));
    say();
    await userEvent.keyboard("{Enter}");
    expect(microphone).toBeUndefined();
    await act(() => new Promise((done) => setTimeout(done, 100)));
    expect(ideas()).toEqual([]);
    await hears("It is for Field Safety.");
    await waitFor(() => expect(ideas()).toHaveLength(1));
    expect(ideas()[0]).toMatchObject({ brandId: "field", idea: "A ladder that is perfect. It is for Field Safety." });
  });

  it("never moves the caret from a word he is correcting, and Cmd+Z takes back what was heard last", async () => {
    await openBox();
    await press();
    say();
    await hears("A god who sells umbrellas.");
    await waitFor(() => expect(box().value).toBe("A god who sells umbrellas."));
    box().setSelectionRange(2, 5);
    await userEvent.keyboard("dog");
    expect(box().value).toBe("A dog who sells umbrellas.");
    say();
    await hears("In the rain.");
    await waitFor(() => expect(box().value).toBe("A dog who sells umbrellas. In the rain."));
    expect(box().selectionStart).toBe(5);
    const isMac = /Mac/.test(navigator.userAgent);
    fireEvent.keyDown(box(), { key: "z", metaKey: isMac, ctrlKey: !isMac });
    expect(box().value).toBe("A dog who sells umbrellas.");
  });

  it("takes back a phrase on a phone too, where he never touched the box", async () => {
    document.documentElement.toggleAttribute("data-touch", true);
    try {
      await openBox(false);
      await press();
      expect(document.activeElement).not.toBe(box());
      say();
      await hears("A dog sells hats.");
      await waitFor(() => expect(box().value).toBe("A dog sells hats."));
      act(() => box().focus());
      const isMac = /Mac/.test(navigator.userAgent);
      fireEvent.keyDown(box(), { key: "z", metaKey: isMac, ctrlKey: !isMac });
      expect(box().value).toBe("");
    } finally {
      document.documentElement.toggleAttribute("data-touch", false);
    }
  });

  it("goes on at the end of a draft from before", async () => {
    localStorage.setItem("alm.idea", JSON.stringify({ text: "A dog sells hats." }));
    await openBox();
    // Where browsers put it, and not where he did.
    expect(box().selectionEnd).toBe("A dog sells hats.".length);
    await press();
    say();
    await hears("in the rain.");
    await waitFor(() => expect(box().value).toBe("A dog sells hats. In the rain."));
  });

  it("puts words where the caret was when he began", async () => {
    await openBox();
    await userEvent.type(box(), "A dog sells umbrellas.");
    box().setSelectionRange(5, 5);
    await press();
    say();
    await hears("in a red hat");
    await waitFor(() => expect(box().value).toBe("A dog in a red hat sells umbrellas."));
    say();
    await hears("and boots");
    await waitFor(() => expect(box().value).toBe("A dog in a red hat and boots sells umbrellas."));
  });

  it("listens for as long as he holds ⌥, and not when it is part of a letter", async () => {
    await openBox();
    fireEvent.keyDown(box(), { key: "Alt" });
    fireEvent.keyDown(box(), { key: "é", altKey: true });
    await act(() => new Promise((done) => setTimeout(done, 300)));
    expect(microphone).toBeUndefined();
    fireEvent.keyUp(box(), { key: "Alt" });
    fireEvent.keyDown(box(), { key: "Alt" });
    await waitFor(() => expect(microphone).toBeDefined());
    fireEvent.keyUp(box(), { key: "Alt" });
    expect(microphone).toBeUndefined();
  });

  it("has his words after the app closed in the middle of a sentence, and only once", async () => {
    await openBox();
    await press();
    say();
    await hears("It is a talk show.");
    await waitFor(() => expect(box().value).toBe("It is a talk show."));
    say();
    cleanup();
    for (const close of closing.splice(0)) close();
    await openBox();
    expect(box().value).toBe("It is a talk show.");
    // Return is quicker than the words from before, and they may say whose idea it is.
    await userEvent.keyboard("{Enter}");
    expect(ideas()).toEqual([]);
    await hears("And the guest is");
    await waitFor(() => expect(ideas()[0]?.idea).toBe("It is a talk show. And the guest is"));
    expect(box().value).toBe("");
  });

  it("doesn't send an idea by itself when he leaves words out that never came", async () => {
    await openBox();
    await userEvent.type(box(), "A ladder that is perfect.");
    await press();
    say();
    await userEvent.keyboard("{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Go on without them" }, { timeout: 15_000 }));
    await screen.findByText(/Part of what you said/);
    expect(ideas()).toEqual([]);
    await userEvent.click(box());
    await userEvent.keyboard("{Enter}");
    expect(ideas()).toHaveLength(1);
    expect(screen.queryByText(/Part of what you said/)).toBeNull();
  });

  it("keeps a pasted script in its lines, where Return makes one more and Cmd+Return sends it", async () => {
    await openBox();
    await userEvent.click(box());
    await userEvent.paste("MARLOW: Over.\nTILDA: Out.");
    await userEvent.keyboard("{Enter}");
    await userEvent.paste("MARLOW: Fine.");
    expect(ideas()).toEqual([]);
    await userEvent.keyboard(isMac ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}");
    expect(ideas()[0]?.idea).toBe("MARLOW: Over.\nTILDA: Out.\nMARLOW: Fine.");
  });
});

it("gets smaller as he writes, and not bigger again before the box is empty", async () => {
  await openBox();
  const size = () => box().closest<HTMLElement>("[data-length]")?.dataset.length;
  expect(size()).toBe("line");
  fireEvent.input(box(), { target: { value: "x".repeat(95) } });
  expect(size()).toBe("some");
  fireEvent.input(box(), { target: { value: "x".repeat(80) } });
  expect(size()).toBe("some");
  fireEvent.input(box(), { target: { value: "" } });
  expect(size()).toBe("line");
});

describe("words in a text", () => {
  it.each([
    ["", "a dog", "", "A dog"],
    ["A dog.", "it barks", "", "A dog. It barks"],
    ["A dog", "that barks", "", "A dog that barks"],
    ["A dog", "that barks", ", loudly", "A dog that barks, loudly"],
    ["He says ", "over", "and out", "He says over and out"],
    ["SCENE ONE\n", "a kitchen", "", "SCENE ONE\nA kitchen"],
  ])("%j + %j + %j", (before, words, after, all) => {
    const { text, end } = joinWords(before, words, after);
    expect(text).toBe(all);
    expect(text.slice(end)).toBe(after);
  });

  it("knows where a place went after an edit", () => {
    expect(movedPlace(5, "A dog sells", "A dog sells hats")).toBe(5);
    expect(movedPlace(11, "A dog sells", "A big dog sells")).toBe(15);
    expect(movedPlace(5, "A dog sells", "sells")).toBe(0);
    expect(movedPlace(3, "abc", "")).toBe(0);
  });
});
