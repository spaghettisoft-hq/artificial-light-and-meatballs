import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IdeaBox } from "../home/IdeaBox";
import { type EntityOf, newId } from "../protocol";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { InlineText } from "../ui";
import { clock, openMemos, setTalkKey, settleWords, TalkButton, TalkNote, useTalk, type Words } from ".";
import { RATE } from "./sound";

let studio: FakeStudio;
let store: Store;
let hear: ((samples: Int16Array<ArrayBuffer>) => void) | undefined;
const closing: (() => void)[] = [];
const notes = new Map<string, string>();
let canSave = true;

/** The line on a storyboard card, as unit E will have it. */
function Note({ scene }: { scene: string }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(notes.get(scene) ?? "");
  const { talking, start, stay, stop, follow } = useTalk({ box: `note:${scene}`, field, save: (all) => canSave && notes.set(scene, all) !== undefined, group: "wall" });
  return (
    <section aria-label={scene}>
      <InlineText ref={field} label="What should change?" value={text} onChange={(next, before) => {
        follow(before, next);
        setText(next);
      }} />
      <TalkButton talking={talking} onTalk={start} onStay={stay} onHush={stop} />
      <TalkNote talking={talking} onLeaveOut={() => undefined} />
    </section>
  );
}

let database = "";
/** `show` puts the page up before the recorder is there, as the app does. */
async function openApp(show: () => void = () => undefined): Promise<void> {
  store = await Store.open({ database, api: new Api(studio.fetch) });
  store.start();
  await waitFor(() => expect(store.cursor).not.toBeNull());
  show();
  closing.push(await openMemos(store, database, async ({ onSound }) => {
    hear = onSound;
    return { stop: () => (hear = undefined) };
  }), () => store.close());
}

beforeEach(async () => {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {} });
  localStorage.clear();
  notes.clear();
  canSave = true;
  studio = new FakeStudio();
  database = newId();
  await openApp();
});
afterEach(() => {
  setTalkKey(undefined);
  cleanup();
  for (const close of closing.splice(0)) close();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

const Wall = ({ scenes }: { scenes: string[] }) => <StoreProvider store={store}><IdeaBox />{scenes.map((scene) => <Note key={scene} scene={scene} />)}</StoreProvider>;
const card = (scene: string) => screen.getByRole("region", { name: scene });
const line = (scene: string) => card(scene).querySelector("textarea")!;
const button = (scene: string) => card(scene).querySelector("button")!;
const idea = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });

function say(): void {
  const sound = Int16Array.from({ length: 5.2 * RATE }, (_, index) => (index < RATE ? 6000 * Math.sin(index / 9) : 0));
  act(() => {
    for (let at = 0; at < sound.length; at += 2000) hear?.(sound.slice(at, at + 2000));
  });
}
async function hears(text: string): Promise<void> {
  const next = () => [...studio.entities.values()].find((each): each is EntityOf<"job"> => each.kind === "job" && each.data.status === "queued" && each.data.type === "transcribe");
  await waitFor(() => expect(next()).toBeDefined());
  const job = next()!;
  await act(async () => void (await studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch: { status: "succeeded", result: { text } } }] })));
}

it("puts words in the field he talks to, and only its own button lights up", async () => {
  render(<Wall scenes={["Kitchen", "Street"]} />);
  await userEvent.click(button("Kitchen"));
  expect(button("Kitchen").dataset.phase).toBe("listening");
  expect(button("Street").dataset.phase).toBe("off");
  expect(idea().placeholder).toBe("What’s the idea?");
  say();
  // He turns to the next card before the words for this one are here.
  await userEvent.click(button("Street"));
  expect(button("Kitchen").dataset.phase).toBe("off");
  say();
  await hears("make it night.");
  await hears("more rain.");
  await waitFor(() => expect(line("Street").value).toBe("More rain."));
  expect(line("Kitchen").value).toBe("Make it night.");
  expect([...notes]).toEqual([["Kitchen", "Make it night."], ["Street", "More rain."]]);
  expect(idea().value).toBe("");
});

it("keeps words for a card that is gone from the screen until it is back", async () => {
  const { rerender } = render(<Wall scenes={["Kitchen"]} />);
  await userEvent.click(button("Kitchen"));
  say();
  rerender(<Wall scenes={[]} />);
  await waitFor(() => expect(hear).toBeUndefined());
  await hears("make it night.");
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(idea().value).toBe("");
  rerender(<Wall scenes={["Kitchen"]} />);
  await waitFor(() => expect(line("Kitchen").value).toBe("Make it night."));
  cleanup();
  notes.set("Kitchen", "");
  render(<Wall scenes={["Kitchen"]} />);
  expect(line("Kitchen").value).toBe("");
});

it("answers ⌥ in the idea box, unless the caret is in another line", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  const keyboard = userEvent.setup();
  await userEvent.click(line("Kitchen"));
  // The idea box is the main one on a screen, so it would take the key as well.
  await keyboard.keyboard("{Alt>}");
  await waitFor(() => expect(button("Kitchen").dataset.phase).toBe("listening"));
  await keyboard.keyboard("{/Alt}");
  await waitFor(() => expect(button("Kitchen").dataset.phase).toBe("off"));
  expect(idea().placeholder).toBe("What’s the idea?");
});

it.each(["took", "left"])("has every word once after a crash that %s the last seconds of localStorage", async (what) => {
  const written = Object.fromEntries(Object.entries(localStorage));
  render(<Wall scenes={["Kitchen"]} />);
  await userEvent.click(button("Kitchen"));
  say();
  await hears("make it night.");
  await waitFor(() => expect(notes.get("Kitchen")).toBe("Make it night."));
  await userEvent.click(button("Kitchen"));
  await waitFor(() => expect(button("Kitchen").dataset.writing).toBeUndefined());
  cleanup();
  for (const close of closing.splice(0)) close();
  if (what === "took") {
    // The words and the note that they landed go together.
    localStorage.clear();
    for (const [key, value] of Object.entries(written)) localStorage.setItem(key, String(value));
    localStorage.setItem("alm.landed", JSON.stringify({ heard: [], waiting: {} }));
    notes.clear();
  }
  await openApp(() => void render(<Wall scenes={["Kitchen"]} />));
  await act(() => new Promise((done) => setTimeout(done, 100)));
  expect(line("Kitchen").value).toBe("Make it night.");
});

it("saves neither the words nor the note about them when there is room for only one", async () => {
  localStorage.setItem("alm.landed", JSON.stringify({ heard: [], waiting: {} }));
  canSave = false;
  render(<Wall scenes={["Kitchen"]} />);
  await userEvent.click(button("Kitchen"));
  say();
  await hears("make it night.");
  await waitFor(() => expect(line("Kitchen").value).toBe("Make it night."));
  expect(JSON.parse(localStorage.getItem("alm.landed") ?? "")).toEqual({ heard: [], waiting: {}, later: {} });
});

it("keeps what he said when the field can't save the words, and brings them back at the next start", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  canSave = false;
  await userEvent.click(button("Kitchen"));
  say();
  await userEvent.click(button("Kitchen"));
  await hears("make it night.");
  await waitFor(() => expect(line("Kitchen").value).toBe("Make it night."));
  cleanup();
  for (const close of closing.splice(0)) close();

  canSave = true;
  await openApp();
  render(<Wall scenes={["Kitchen"]} />);
  await waitFor(() => expect(line("Kitchen").value).toBe("Make it night."));
  cleanup();
  for (const close of closing.splice(0)) close();
  notes.clear();
  await openApp();
  render(<Wall scenes={["Kitchen"]} />);
  await act(() => new Promise((done) => setTimeout(done, 100)));
  expect(line("Kitchen").value).toBe("");
});

it("forgets that words have landed only once their recording is gone, and leaves other notes alone", async () => {
  // How far he has listened in the Listening room, under a name of its own.
  localStorage.setItem("alm.heard", "[1,2]");
  render(<Wall scenes={["Kitchen"]} />);
  await userEvent.click(button("Kitchen"));
  say();
  await hears("make it night.");
  await userEvent.click(button("Kitchen"));
  await waitFor(() => expect(button("Kitchen").dataset.writing).toBeUndefined());
  const landed = () => (JSON.parse(localStorage.getItem("alm.landed") ?? "") as { heard: unknown[] }).heard;
  expect(landed()).toHaveLength(1);
  settleWords("note:Kitchen");
  await waitFor(() => expect(landed()).toEqual([]));
  expect(localStorage.getItem("alm.heard")).toBe("[1,2]");
});

const key = (type: "down" | "up", which: object = { key: "Alt", code: "AltLeft" }) => act(() => void (type === "down" ? fireEvent.keyDown : fireEvent.keyUp)(document.activeElement ?? document.body, which));
function tap(which?: object): void {
  key("down", which);
  key("up", which);
}
const passes = (ms: number) => act(() => new Promise((done) => setTimeout(done, ms)));

it("stays on after two taps of ⌥, and one more ends it", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  act(() => line("Kitchen").focus());
  tap();
  await passes(250);
  expect(hear, "One tap means nothing.").toBeUndefined();
  await passes(250);
  tap();
  tap();
  await waitFor(() => expect(button("Kitchen").dataset.phase).toBe("listening"));
  expect(card("Kitchen").textContent).toContain("It stays on.");
  // A letter with it is a letter, and so is anything else he types.
  key("down");
  fireEvent.keyDown(line("Kitchen"), { key: "é", altKey: true });
  key("up");
  fireEvent.keyDown(line("Kitchen"), { key: "a" });
  act(() => void window.dispatchEvent(new Event("blur")));
  await passes(250);
  expect(button("Kitchen").dataset.phase).toBe("listening");
  tap();
  expect(button("Kitchen").dataset.phase).toBe("off");
  expect(hear).toBeUndefined();
});

it("goes on while he draws on something and holds ⌥, and a click with it is only a click", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  act(() => line("Kitchen").focus());
  key("down");
  await waitFor(() => expect(hear).toBeDefined());
  fireEvent.pointerDown(document.body);
  expect(hear).toBeDefined();
  key("up");
  expect(hear).toBeUndefined();
  key("down");
  fireEvent.pointerDown(document.body);
  await passes(250);
  expect(hear).toBeUndefined();
  key("up");
});

it("ends with Escape, which does nothing else then", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  act(() => line("Kitchen").focus());
  tap();
  tap();
  await waitFor(() => expect(hear).toBeDefined());
  expect(fireEvent.keyDown(line("Kitchen"), { key: "Escape" })).toBe(false);
  expect(hear).toBeUndefined();
  expect(document.activeElement).toBe(line("Kitchen"));
  fireEvent.keyDown(line("Kitchen"), { key: "Escape" });
  expect(document.activeElement).not.toBe(line("Kitchen"));
});

it("answers another key when he wants that, and ⌥ no more", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  setTalkKey("alt-right");
  tap();
  tap();
  await passes(250);
  expect(hear).toBeUndefined();
  const right = { key: "Alt", code: "AltRight" };
  tap(right);
  tap(right);
  await waitFor(() => expect(hear).toBeDefined());
  expect(button("Kitchen").dataset.tipKeys).toBe("alt-right");
});

it("goes on after a press of the button, and ends when he lets go after holding it", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  fireEvent.pointerDown(button("Kitchen"), { button: 0 });
  await waitFor(() => expect(hear).toBeDefined());
  await passes(400);
  fireEvent.pointerUp(button("Kitchen"));
  fireEvent.click(button("Kitchen"));
  await waitFor(() => expect(button("Kitchen").dataset.phase).toBe("off"));
  await userEvent.click(button("Kitchen"));
  expect(button("Kitchen").dataset.stays).toBe("");
  await userEvent.click(button("Kitchen"));
  expect(button("Kitchen").dataset.phase).toBe("off");
  // A keyboard has no way to hold it.
  act(() => button("Kitchen").focus());
  await userEvent.keyboard("{Enter}");
  expect(button("Kitchen").dataset.stays).toBe("");
});

it("stays on when he turns it on again right after its card was gone", async () => {
  const { rerender } = render(<Wall scenes={["Kitchen"]} />);
  await userEvent.click(button("Kitchen"));
  rerender(<Wall scenes={[]} />);
  tap();
  expect(hear).toBeUndefined();
  rerender(<Wall scenes={["Kitchen"]} />);
  await userEvent.click(button("Kitchen"));
  await passes(400);
  expect(button("Kitchen").dataset).toMatchObject({ phase: "listening", stays: "" });
});

/** The page is busy for this long, as when it opens a microphone on a busy Mac. */
function isBusy(ms: number): void {
  const until = performance.now() + ms;
  while (performance.now() < until);
}
/** The same event, but it happened at another time than the page got to it. */
const happened = (type: string, at: number, init: object) => {
  const event = new (type.startsWith("key") ? KeyboardEvent : MouseEvent)(type, { bubbles: true, cancelable: true, ...init });
  Object.defineProperty(event, "timeStamp", { value: at });
  return event;
};

it("takes a short press for one, also when the page gets to it late", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  const begin = performance.now();
  act(() => {
    button("Kitchen").dispatchEvent(happened("pointerdown", begin, { button: 0 }));
    isBusy(450);
  });
  act(() => void button("Kitchen").dispatchEvent(happened("pointerup", begin + 60, { button: 0 })));
  fireEvent.click(button("Kitchen"));
  await waitFor(() => expect(button("Kitchen").dataset.stays).toBe(""));
  await userEvent.click(button("Kitchen"));
  // And when letting go is only sent once the page has answered.
  fireEvent.pointerDown(button("Kitchen"), { button: 0 });
  isBusy(450);
  await passes(20);
  fireEvent.pointerUp(button("Kitchen"));
  fireEvent.click(button("Kitchen"));
  await waitFor(() => expect(button("Kitchen").dataset.stays).toBe(""));
});

it("takes two quick taps for two taps, also when the page gets to them late", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  act(() => line("Kitchen").focus());
  const alt = { key: "Alt", code: "AltLeft" };
  const begin = performance.now();
  act(() => void line("Kitchen").dispatchEvent(happened("keydown", begin, alt)));
  // By now it looks as if he held it.
  await passes(300);
  act(() => {
    line("Kitchen").dispatchEvent(happened("keyup", begin + 50, alt));
    line("Kitchen").dispatchEvent(happened("keydown", begin + 140, alt));
    line("Kitchen").dispatchEvent(happened("keyup", begin + 190, alt));
  });
  await waitFor(() => expect(button("Kitchen").dataset.stays).toBe(""));
});

it("goes along to another card he goes on in, and ends when he turns to something else", async () => {
  render(<Wall scenes={["Kitchen", "Street"]} />);
  await userEvent.click(button("Kitchen"));
  const first = hear;
  say();
  act(() => line("Street").focus());
  expect(button("Kitchen").dataset.phase).toBe("off");
  expect(button("Street").dataset).toMatchObject({ phase: "listening", stays: "" });
  expect(hear, "The microphone never closed.").toBe(first);
  say();
  act(() => idea().focus());
  expect(hear).toBeUndefined();
  await hears("make it night.");
  await hears("more rain.");
  await waitFor(() => expect(line("Street").value).toBe("More rain."));
  expect(line("Kitchen").value).toBe("Make it night.");
});

it.each([[false, false], [true, true]])("ends when he types in something else, unless it is for the main field, which is so: %s", async (isMain, isOn) => {
  render(<><Wall scenes={["Kitchen"]} /><input aria-label="Camera" /><input type="checkbox" aria-label="Later" /></>);
  if (isMain) act(() => idea().focus());
  await userEvent.click(isMain ? screen.getAllByRole("button", { name: "Talk" })[0]! : button("Kitchen"));
  expect(hear).toBeDefined();
  act(() => screen.getByRole("checkbox", { name: "Later" }).focus());
  expect(hear).toBeDefined();
  act(() => screen.getByRole("textbox", { name: "Camera" }).focus());
  expect(hear !== undefined).toBe(isOn);
});

it("ends when he leaves the page he sees it on", async () => {
  render(<Wall scenes={["Kitchen"]} />);
  await userEvent.click(button("Kitchen"));
  const hidden = Object.getOwnPropertyDescriptor(Document.prototype, "hidden")!;
  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  Object.defineProperty(document, "hidden", hidden);
  Reflect.deleteProperty(document, "hidden");
  expect(hear).toBeUndefined();
});

const said: { box: string; words: Words }[] = [];
/** One card at a time. The one before stays for as long as its words are on their way. */
function Card({ scene, isUp }: { scene: string; isUp: boolean }) {
  const { talking, start, stay, stop } = useTalk({ box: scene, onHeard: (words) => said.push({ box: scene, words }) > 0, isMain: isUp, group: "cards" });
  return isUp ? <section aria-label={scene}><TalkButton talking={talking} onTalk={start} onStay={stay} onHush={stop} /></section> : null;
}

it.each([true, false])("goes on with the next card in the middle of a sentence, and each has what was said to it, with the old one kept: %s", async (isKept) => {
  said.length = 0;
  const began = clock();
  const { rerender } = render(<StoreProvider store={store}><Card key="two" scene="two" isUp /></StoreProvider>);
  await userEvent.click(button("two"));
  const first = hear;
  say();
  // Not done with it yet.
  act(() => first?.(Int16Array.from({ length: 0.5 * RATE }, (_, index) => 6000 * Math.sin(index / 9))));
  rerender(<StoreProvider store={store}>{isKept && <Card key="two" scene="two" isUp={false} />}<Card key="three" scene="three" isUp /></StoreProvider>);
  expect(hear).toBe(first);
  expect(button("three").dataset).toMatchObject({ phase: "listening", stays: "" });
  await passes(400);
  expect(hear, "Nobody turns it off later.").toBe(first);
  say();
  await hears("make it night.");
  await hears("and closer.");
  await hears("more rain.");
  await waitFor(() => expect(said.filter(({ box }) => box === "three")).toHaveLength(1));
  if (!isKept) {
    expect(said).toHaveLength(1);
    rerender(<StoreProvider store={store}><Card key="two" scene="two" isUp /></StoreProvider>);
  }
  await waitFor(() => expect(said).toHaveLength(3));
  const two = said.filter(({ box }) => box === "two").map(({ words }) => words);
  expect(two.map(({ text }) => text)).toEqual(["make it night.", "and closer."]);
  expect(new Set(said.map(({ words }) => words.id)).size).toBe(3);
  // On one clock, in the order he said them.
  expect(two[0]!.from).toBeLessThan(two[0]!.to);
  expect(two[0]!.to).toBeLessThanOrEqual(two[1]!.from);
  expect(two[0]!.from).toBeGreaterThan(began - 2000);
});

it("shows the newest words in a part that scrolls by itself, though they would still fit in the window", async () => {
  render(<StoreProvider store={store}><div data-testid="part" style={{ overflowY: "auto", scrollPaddingBottom: "40px" }}><Note scene="Kitchen" /></div></StoreProvider>);
  const at = (bottom: number) => () => ({ bottom, top: 0, left: 0, right: 300, width: 300, height: bottom, x: 0, y: 0, toJSON: () => "" });
  screen.getByTestId("part").getBoundingClientRect = at(500);
  const shown = vi.fn();
  line("Kitchen").scrollIntoView = shown;
  await userEvent.click(button("Kitchen"));
  line("Kitchen").getBoundingClientRect = at(450);
  say();
  await hears("a dog");
  await waitFor(() => expect(line("Kitchen").value).toBe("A dog"));
  expect(shown).not.toHaveBeenCalled();
  line("Kitchen").getBoundingClientRect = at(480);
  say();
  await hears("that barks");
  await waitFor(() => expect(line("Kitchen").value).toBe("A dog that barks"));
  expect(shown).toHaveBeenCalledWith({ block: "end" });
});
