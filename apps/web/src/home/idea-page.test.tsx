import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openMemos } from "../memo";
import type { openMicrophone } from "../memo/microphone";
import { RATE } from "../memo/sound";
import { type EntityOf, newId } from "../protocol";
import { listenForKeys } from "../shell/commands";
import { go, here } from "../shell/router";
import { rememberTyping } from "../shell/typing";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { isMac } from "../ui/keys";
import Home from "./Home";

let studio: FakeStudio;
let store: Store;
let database: string;
let hear: ((samples: Int16Array<ArrayBuffer>) => void) | undefined;
const closing: (() => void)[] = [];
const pretend: typeof openMicrophone = async ({ onSound }) => {
  hear = onSound;
  return { stop: () => (hear = undefined) };
};

const LONG = "A talk show host is done with one guest, and turns to the camera. She says something over the top about the next two.\n\nHost: So how does it work?\nBruno: You press it.\nPercy: Then you talk.\nHost: And then you post it?\nBruno: There is no feed.";
const KIT = { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", look: "Orange.", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };

async function open(): Promise<void> {
  store = await Store.open({ database, api: new Api(studio.fetch) });
  store.start();
  await waitFor(() => expect(store.list("brand")).toHaveLength(1));
  const stopMemos = await openMemos(store, database, pretend);
  render(<StoreProvider store={store}><Home /></StoreProvider>);
  closing.push(stopMemos, () => store.close());
}

beforeEach(async () => {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {} });
  localStorage.clear();
  sessionStorage.clear();
  go("/");
  studio = new FakeStudio();
  await studio.write({ label: "Kit", ops: [{ op: "create", kind: "brand", id: "wt", projectId: null, data: KIT }] });
  database = newId();
  closing.push(listenForKeys(), rememberTyping());
});
afterEach(() => {
  cleanup();
  for (const close of closing.splice(0)) close();
  Reflect.deleteProperty(navigator, "mediaDevices");
  go("/");
});

const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
const button = (name: string | RegExp) => screen.queryByRole("button", { name });
const isPage = () => button(/^Put it aside/) !== null;
const films = () => store.list("project").map(({ data }) => data);
const jobs = () => store.list("job").map(({ data }) => [data.type, data.input]);
const send = () => userEvent.keyboard(isMac ? "{Meta>}{Enter}{/Meta}" : "{Control>}{Enter}{/Control}");

describe("an idea of more than a few lines", () => {
  it("gets the page in the field it began in, with the caret and every word where they were", async () => {
    await open();
    const field = box();
    await userEvent.click(field);
    await userEvent.keyboard("A talk show.");
    expect(isPage()).toBe(false);
    await userEvent.paste(` ${"The host turns to the camera. ".repeat(8)}`);
    expect(isPage()).toBe(true);
    expect(box()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(field.value.length);
    // In the middle of the text, a new paragraph is only that.
    field.setSelectionRange(12, 12);
    await userEvent.keyboard("{Enter}{Enter}Then:");
    expect(field.value.slice(0, 20)).toBe("A talk show.\n\nThen: ");
    expect(films()).toEqual([]);
  });

  it("goes to the writers with the whole conversation in it, and is a script only when he says so", async () => {
    await open();
    await userEvent.click(box());
    await userEvent.paste(LONG);
    await send();
    expect(films()[0]?.idea).toBe(LONG);
    await waitFor(() => expect(jobs()).toEqual([["pitch", expect.objectContaining({ round: 1, run: expect.any(String) as string })]]));
    expect(here()).toMatchObject({ kind: "project", room: "script" });
  });

  it("goes straight to scenes from its own button, or waits for later", async () => {
    await open();
    await userEvent.click(box());
    await userEvent.paste(LONG);
    await userEvent.click(screen.getByRole("button", { name: "Use it as the script" }));
    await waitFor(() => expect(jobs()).toEqual([["write", expect.objectContaining({ from: "idea" })]]));
    act(() => go("/"));
    await userEvent.click(box());
    await userEvent.paste(`Another one. ${LONG}`);
    await userEvent.click(screen.getByRole("button", { name: "Keep for later" }));
    expect(films()).toHaveLength(2);
    expect(here()).toMatchObject({ kind: "page", page: "home" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(jobs()).toHaveLength(1);
    // Only this one was for later. The switch beside a short idea is as he left it.
    await userEvent.click(box());
    await userEvent.keyboard("Hats");
    expect(button("Starts right away")).not.toBeNull();
  });

  it("says what the writers don't know about the product", async () => {
    await open();
    await userEvent.click(box());
    await userEvent.paste(`For Whistle-Stop. ${LONG}`);
    expect(screen.getByText(/Nobody has told them what it is, what’s funny here or how it talks\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Tell them" }).getAttribute("href")).toBe("/products/wt");
  });

  it("is put aside with Escape, waits on Home with its words, and opens again when he presses on them", async () => {
    await open();
    await userEvent.click(box());
    await userEvent.paste(LONG);
    await userEvent.keyboard("{Escape}");
    expect(isPage()).toBe(false);
    expect(box().value).toBe(LONG);
    expect(document.activeElement).not.toBe(box());
    // He goes elsewhere and comes back.
    cleanup();
    render(<StoreProvider store={store}><Home /></StoreProvider>);
    expect(isPage()).toBe(false);
    expect(box().value).toBe(LONG);
    await userEvent.click(box());
    expect(isPage()).toBe(true);
    expect(films()).toEqual([]);
  });

  it("opens when he talks to it, and stays open when he is done", async () => {
    await open();
    await userEvent.click(box());
    await userEvent.paste(LONG);
    await userEvent.keyboard("{Escape}");
    // As on a phone, where talking doesn't put the caret in it.
    document.documentElement.setAttribute("data-touch", "");
    try {
      await userEvent.click(screen.getByRole("button", { name: "Talk" }));
      await waitFor(() => expect(isPage()).toBe(true));
      await userEvent.click(await screen.findByRole("button", { name: "Stop listening" }));
      await screen.findByRole("button", { name: "Talk" });
      expect(isPage()).toBe(true);
    } finally {
      document.documentElement.removeAttribute("data-touch");
    }
  });

  it("is open again after a reload in the middle of it", async () => {
    await open();
    await userEvent.click(box());
    await userEvent.paste(LONG);
    // The page is gone without a goodbye, so nothing on it is cleaned up.
    const kept = sessionStorage.getItem("alm.idea.page");
    cleanup();
    expect(kept).not.toBeNull();
    sessionStorage.setItem("alm.idea.page", kept ?? "");
    render(<StoreProvider store={store}><Home /></StoreProvider>);
    expect(isPage()).toBe(true);
    expect(box().value).toBe(LONG);
  });

  it("begins a new paragraph where he pauses long after a sentence, and nowhere else", async () => {
    await open();
    await userEvent.click(screen.getByRole("button", { name: "Talk" }));
    await waitFor(() => expect(hear).toBeDefined());
    /** A second of voice, and then nothing. */
    const say = (pause: number) => act(() => {
      const sound = Int16Array.from({ length: (1 + pause) * RATE }, (_, index) => (index < RATE ? 6000 * Math.sin(index / 9) : 0));
      for (let at = 0; at < sound.length; at += 2000) hear?.(sound.slice(at, at + 2000));
    });
    const writes = async (text: string) => {
      const next = () => [...studio.entities.values()].find((each): each is EntityOf<"job"> => each.kind === "job" && each.data.status === "queued" && each.data.type === "transcribe");
      await waitFor(() => expect(next()).toBeDefined());
      const job = next()!;
      await act(async () => void (await studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch: { status: "succeeded", result: { text } } }] })));
    };
    say(2);
    say(4);
    say(4);
    say(2);
    for (const words of ["A dog walks in.", "It sits down.", "then the host", "says hello."]) await writes(words);
    await waitFor(() => expect(box().value).toBe("A dog walks in. It sits down.\n\nThen the host says hello."));
  });
});
