import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openMemos } from "../memo";
import { RATE } from "../memo/sound";
import { newId } from "../protocol";
import { type Store, StoreProvider, useEntity } from "../store";
import { openFilm } from "../test/film";
import { Tune } from "./Tune";

let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
let hear: ((samples: Int16Array<ArrayBuffer>) => void) | undefined;
let close: () => void;
let database = "";

/** The app's own code, once for each page he has open. */
type Page = { Tune: typeof Tune; StoreProvider: typeof StoreProvider; useEntity: typeof useEntity; openMemos: typeof openMemos };
const HERE: Page = { Tune, StoreProvider, useEntity, openMemos };

/** Starts the recorder, as the app does. */
async function openRecorder(page = HERE): Promise<void> {
  close = await page.openMemos(store, database, async ({ onSound }) => {
    hear = onSound;
    return { stop: () => (hear = undefined) };
  });
}

beforeEach(async () => {
  database = `talk-${newId()}`;
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {} });
  localStorage.clear();
  film = await openFilm([{ id: "s1", title: "Kitchen" }, { id: "s2", title: "Street" }]);
  store = film.store;
  await openRecorder();
});
afterEach(() => {
  cleanup();
  close();
  store.close();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

function Card({ id, page }: { id: string; page: Page }) {
  const scene = page.useEntity("scene", id);
  return <li tabIndex={-1} data-card={id} aria-label={id}>{scene && <page.Tune scene={scene} name={id} />}</li>;
}
const Wall = ({ ids = ["s1", "s2"], page = HERE }: { ids?: string[]; page?: Page }) => <page.StoreProvider store={store}><ul>{ids.map((id) => <Card key={id} id={id} page={page} />)}</ul></page.StoreProvider>;
const line = (id: string) => screen.getByRole<HTMLTextAreaElement>("textbox", { name: `What should change in ${id}` });
const microphone = (id: string) => screen.getByRole("listitem", { name: id }).querySelector<HTMLButtonElement>(".talk-button")!;
const jobs = (type: string) => [...film.studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === type ? [one] : []));
const notes = () => jobs("crew").map(({ data }) => data.input);

/** A second of voice, and then quiet. */
function say(): void {
  const sound = Int16Array.from({ length: 5.2 * RATE }, (_, index) => (index < RATE ? 6000 * Math.sin(index / 9) : 0));
  act(() => {
    for (let at = 0; at < sound.length; at += 2000) hear?.(sound.slice(at, at + 2000));
  });
}
async function writtenDown(fields: object): Promise<void> {
  const next = () => jobs("transcribe").find(({ data }) => data.status === "queued");
  await waitFor(() => expect(next()).toBeDefined());
  const job = next()!;
  await act(async () => void (await film.studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch: { ...fields } }] })));
}
const hears = (text: string) => writtenDown({ status: "succeeded", result: { text } });

it("sends what he said by itself, once the last words are here, and he is on the next card by then", async () => {
  render(<Wall />);
  await userEvent.click(microphone("s1"));
  expect(line("s1").placeholder).toBe("I’m listening.");
  say();
  await userEvent.type(line("s1"), "{Enter}");
  expect(document.activeElement).toBe(screen.getByRole("listitem", { name: "s1" }));
  expect(notes()).toEqual([]);
  await userEvent.click(line("s2"));
  await hears("closer on the host.");
  await waitFor(() => expect(notes()).toEqual([{ prompt: "Closer on the host.", context: { ask: "scene", sceneId: "s1" } }]));
  expect(line("s1").value).toBe("");
  expect(document.activeElement).toBe(line("s2"));
});

it("keeps the note for him when a part of it couldn't be written down", async () => {
  render(<Wall />);
  await userEvent.type(line("s1"), "Closer");
  await userEvent.click(microphone("s1"));
  say();
  await userEvent.type(line("s1"), "{Enter}");
  // It is asked for again before it counts as lost.
  for (let tries = 0; tries < 3; tries += 1) await writtenDown({ status: "failed", error: "No." });
  await screen.findByText(/couldn’t be written down/);
  expect(line("s1").value).toBe("Closer");
  expect(notes()).toEqual([]);
});

it("still sends it when he had left the wall before the words came", async () => {
  const { rerender } = render(<Wall />);
  await userEvent.click(microphone("s1"));
  say();
  await userEvent.type(line("s1"), "{Enter}");
  rerender(<Wall ids={["s2"]} />);
  await hears("make it night.");
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(notes()).toEqual([]);
  rerender(<Wall />);
  await waitFor(() => expect(notes()).toEqual([{ prompt: "Make it night.", context: { ask: "scene", sceneId: "s1" } }]));
  expect(line("s1").value).toBe("");
  // Once, however often he comes back.
  rerender(<Wall ids={["s2"]} />);
  rerender(<Wall />);
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(notes()).toHaveLength(1);
});

/** Another run of the app, or another tab: nothing it had in memory is there, and what is on the device is. */
async function anotherPage(): Promise<Page> {
  vi.resetModules();
  const [line, all, memo] = [await import("./Tune"), await import("../store"), await import("../memo")];
  return { Tune: line.Tune, StoreProvider: all.StoreProvider, useEntity: all.useEntity, openMemos: memo.openMemos };
}

it("never sends by itself after a reload, because by then nobody knows whether a word is missing", async () => {
  const { rerender } = render(<Wall />);
  await userEvent.type(line("s1"), "Closer");
  await userEvent.click(microphone("s1"));
  say();
  await userEvent.type(line("s1"), "{Enter}");
  rerender(<Wall ids={["s2"]} />);
  for (let tries = 0; tries < 3; tries += 1) await writtenDown({ status: "failed", error: "No." });
  cleanup();
  close();
  const page = await anotherPage();
  await openRecorder(page);
  render(<Wall page={page} />);
  await act(() => new Promise((done) => setTimeout(done, 100)));
  expect(line("s1").value).toBe("Closer");
  expect(notes()).toEqual([]);
});

it("leaves a note to the tab he is saying it in", async () => {
  render(<Wall />);
  await userEvent.type(line("s1"), "Closer");
  await userEvent.click(microphone("s1"));
  say();
  await userEvent.type(line("s1"), "{Enter}");
  const tab = await anotherPage();
  const other = render(<Wall page={tab} ids={["s1"]} />, { container: document.body.appendChild(document.createElement("div")) });
  await act(() => new Promise((done) => setTimeout(done, 100)));
  expect(notes()).toEqual([]);
  other.unmount();
  await hears("on the host.");
  await waitFor(() => expect(notes().map(({ prompt }) => prompt)).toEqual(["Closer on the host."]));
});

it("stops listening when he approves the scene, and doesn't send the note later", async () => {
  render(<Wall />);
  await userEvent.click(microphone("s1"));
  say();
  await userEvent.type(line("s1"), "{Enter}");
  await userEvent.click(microphone("s2"));
  expect(hear).toBeDefined();
  const setStatus = (id: string, status: "approved" | "revise") => act(() => void store.change("Status", (tx) => tx.patch("scene", id, { status })));
  setStatus("s1", "approved");
  expect(hear, "He talks to the other one.").toBeDefined();
  setStatus("s2", "approved");
  // It would have gone along to the next card, and there is none.
  await waitFor(() => expect(hear).toBeUndefined());
  await hears("closer.");
  setStatus("s1", "revise");
  await waitFor(() => expect(line("s1").value).toBe("Closer."));
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(notes()).toEqual([]);
});

it("doesn't send when he goes back into the words", async () => {
  render(<Wall />);
  await userEvent.click(microphone("s1"));
  say();
  await userEvent.type(line("s1"), "{Enter}");
  await userEvent.click(line("s1"));
  await hears("closer.");
  await waitFor(() => expect(line("s1").value).toBe("Closer."));
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(notes()).toEqual([]);
});
