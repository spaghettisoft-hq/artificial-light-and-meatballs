import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectScreen } from "../project/ProjectScreen";
import { newId } from "../protocol";
import { go, here } from "../shell/router";
import { undoCommands } from "../shell/undo";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { IdeaBox } from "./IdeaBox";

let studio: FakeStudio;
let store: Store;
/** What the studio was asked, in order. */
let asked: string[];
let whenAsked: (path: string) => Promise<void> | undefined;
const kit = (name: string) => ({ name, version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] });

beforeEach(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  localStorage.clear();
  go("/");
  asked = [];
  whenAsked = () => undefined;
  studio = new FakeStudio();
  await studio.write({ label: "Seed", ops: [{ op: "create", kind: "brand", id: "wt", projectId: null, data: kit("Whistle-Stop") }, { op: "create", kind: "brand", id: "alm", projectId: null, data: kit("ALM") }] });
  store = await Store.open({
    database: newId(),
    pauseMs: 20,
    api: new Api(async (path, init) => {
      if (init?.method === "POST") asked.push(path);
      await whenAsked(path);
      // The imitation has no runs.
      if (path.endsWith("/stop")) return Response.json({ seq: 0, entities: [] });
      return studio.fetch(path, init);
    }),
  });
  store.start();
  await waitFor(() => expect(store.list("brand")).toHaveLength(2));
});
afterEach(() => {
  cleanup();
  store.close();
});

const show = (page: React.ReactNode) => render(<StoreProvider store={store}>{page}</StoreProvider>);
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
const type = (text: string) => fireEvent.input(box(), { target: { value: text } });
const press = (id: "undo" | "redo") => act(() => void undoCommands(store).find((one) => one.id === id)?.run());
const films = () => store.list("project").map(({ data }) => data.idea);
const attach = (...files: File[]) => fireEvent.drop(box().form as HTMLFormElement, { dataTransfer: { types: ["Files"], files, getData: () => "" } });
const references = () => store.list("reference").map(({ data }) => data.title);
const jobs = () => [...studio.entities.values()].flatMap((one) => (one.kind === "job" ? [one] : []));
/** He presses Return in the box on Home, and is on the wall. Returns the film. */
function send(text: string): string {
  const home = show(<IdeaBox />);
  type(text);
  fireEvent.submit(box().form as HTMLFormElement);
  home.unmount();
  const place = here();
  if (place.kind !== "project") throw new Error("Return leads to the wall.");
  store.projectOnScreen = place.id;
  return place.id;
}
/** Whatever this device has for an idea box. */
const keptIdeas = (): string => Object.entries(localStorage).flatMap(([key, text]) => (key.startsWith("alm.idea") ? [text] : [])).join();
/** The page he comes to when the wall goes away. */
function home(): void {
  store.projectOnScreen = null;
  show(<IdeaBox />);
}

it("is as if Return had never happened: no film, nobody at work, and his words with the caret behind them", async () => {
  const id = send("A man talks to his fridge.\nIt says over and out.");
  await waitFor(() => expect(jobs()).toHaveLength(1));
  // The writers sit down, and sign for it.
  await studio.write({ label: "Writers started", ops: [{ op: "create", kind: "pitch", id: "p1", projectId: id, data: { round: 1, writer: { vendor: "anthropic", model: "m" }, title: "", premise: "", lines: [], why: "", status: "writing" } }] }, { type: "agent", name: "Writers" });
  await waitFor(() => expect(store.get("pitch", "p1")).toBeTruthy());
  press("undo");
  expect(here()).toEqual({ kind: "page", page: "home" });
  expect(films()).toEqual([]);
  // They are on this device at once, whatever happens next.
  expect(keptIdeas()).toContain("over and out");
  home();
  expect(box().value).toBe("A man talks to his fridge.\nIt says over and out.");
  expect(document.activeElement).toBe(box());
  expect([box().selectionStart, box().selectionEnd]).toEqual([box().value.length, box().value.length]);
  const run = jobs()[0]?.data.input.run;
  await waitFor(() => expect(asked).toContain(`/api/runs/${run}/stop`));
  await waitFor(() => expect(studio.entities.get(id)?.deleted).toBe(true));
  expect(store.notice).toBeFalsy();
});

it("brings back what he chose and what he attached too", async () => {
  const at = show(<IdeaBox />);
  type("A lamp");
  fireEvent.click(screen.getByRole("radio", { name: "Presentation" }));
  fireEvent.paste(box(), { clipboardData: { files: [], getData: () => "https://lamp.example/" } });
  fireEvent.click(screen.getByRole("button", { name: /^What it is for/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "ALM", hidden: true }));
  fireEvent.submit(box().form as HTMLFormElement);
  at.unmount();
  press("undo");
  home();
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Presentation" }).checked).toBe(true);
  expect(screen.getByText("lamp.example/")).toBeTruthy();
  expect(screen.getByRole("button", { name: "What it is for: for ALM" })).toBeTruthy();
});

it("gives his words back as an idea, whichever button on the page he had pressed", async () => {
  const long = `A host turns to the camera. ${"She says something over the top. ".repeat(7)}\nHost: How?\nBruno: You press it.\nPercy: Then you talk.`;
  for (const button of ["Use it as the script", "Keep for later"]) {
    const at = show(<IdeaBox onPage={() => undefined} />);
    type(long);
    fireEvent.click(screen.getByRole("button", { name: button }));
    at.unmount();
    const place = here();
    store.projectOnScreen = place.kind === "project" ? place.id : null;
    press("undo");
    const next = show(<IdeaBox onPage={() => undefined} />);
    expect(box().value).toBe(long);
    const before = jobs().length;
    fireEvent.click(screen.getByRole("button", { name: /^Start the writers/ }));
    await waitFor(() => expect(jobs().length).toBeGreaterThan(before));
    expect(jobs().at(-1)?.data.type).toBe("pitch");
    expect(jobs().filter(({ data }) => data.type === "pitch").length).toBeGreaterThan(0);
    next.unmount();
    press("undo");
    const last = show(<IdeaBox onPage={() => undefined} />);
    type("");
    type("Hats");
    expect(screen.getByRole("button", { name: "Starts right away" })).toBeTruthy();
    type("");
    last.unmount();
  }
});

it("stops the writers also when he takes it back while they are being asked", async () => {
  let arrive = () => {};
  whenAsked = (path) => (path === "/api/jobs" ? new Promise((resolve) => (arrive = resolve)) : undefined);
  send("A lamp that hums.");
  await waitFor(() => expect(asked).toContain("/api/jobs"));
  press("undo");
  const before = asked.filter((path) => path.endsWith("/stop")).length;
  arrive();
  await waitFor(() => expect(asked.filter((path) => path.endsWith("/stop")).length).toBeGreaterThan(before));
  expect(store.notice).toBeFalsy();
});

it("asks nobody when he takes it back before the studio heard of it", async () => {
  studio.isDown = true;
  send("A lamp that hums.");
  press("undo");
  studio.isDown = false;
  home();
  expect(box().value).toBe("A lamp that hums.");
  await waitFor(() => expect(store.waitingCount).toBe(0), { timeout: 20_000 });
  expect(jobs()).toEqual([]);
  expect(Object.keys(localStorage).filter((key) => key.startsWith("alm.asked."))).toEqual([]);
});

it("never goes over an idea he has begun since", async () => {
  send("The first one.");
  home();
  type("The second one");
  press("undo");
  expect(box().value).toBe("The second one");
  expect(films()).toEqual([]);
  expect(store.notice?.text).toBe("Took that project back. Cmd+Shift+Z brings it again.");
  press("redo");
  expect(films()).toEqual(["The first one."]);
  expect(box().value).toBe("The second one");
});

it("takes the words out of the box again when he does it again, and shows him who writes", async () => {
  const id = send("A lamp that hums.");
  press("undo");
  home();
  press("redo");
  expect(here()).toMatchObject({ kind: "project", id, room: "script" });
  expect(films()).toEqual(["A lamp that hums."]);
  expect(box().value).toBe("");
  expect(keptIdeas()).not.toContain("lamp");
  // And once more.
  store.projectOnScreen = id;
  press("undo");
  expect(films()).toEqual([]);
  expect(box().value).toBe("A lamp that hums.");
});

it("clears only the words it gave back, whatever another tab has written down", async () => {
  send("The first one.");
  press("undo");
  home();
  type("Another idea altogether");
  // The other tab still has the old one, and wrote it down last.
  localStorage.setItem("alm.idea", JSON.stringify({ text: "The first one." }));
  press("redo");
  expect(box().value).toBe("Another idea altogether");
  expect(films()).toEqual(["The first one."]);
});

it("takes the files along, there and back, whether they had arrived or not", async () => {
  const at = show(<IdeaBox />);
  type("A lamp that hums.");
  const [small, large] = [new File(["small"], "small.png", { type: "image/png" }), new File(["large, and slow"], "large.png", { type: "image/png" })];
  let arrive = () => {};
  const upload = store.api.upload.bind(store.api);
  vi.spyOn(store.api, "upload").mockImplementation(async (blob, ...rest) => {
    if (blob === large) await new Promise<void>((resolve) => (arrive = resolve));
    return upload(blob, ...rest);
  });
  attach(small, large);
  fireEvent.submit(box().form as HTMLFormElement);
  at.unmount();
  const [film] = store.list("project");
  if (!film) throw new Error("There is no film.");
  store.projectOnScreen = film.id;
  await waitFor(() => expect(references()).toEqual(["small.png"]));
  // One press, though the first file was a step of its own.
  press("undo");
  expect(films()).toEqual([]);
  expect(references()).toEqual([]);
  expect(store.uploads.waitingFor(film.id)).toEqual([]);
  home();
  expect(screen.getAllByRole("button", { name: /^Remove (small|large)\.png/ })).toHaveLength(2);
  press("redo");
  expect(references()).toEqual(["small.png"]);
  expect(store.uploads.waitingFor(film.id).map(({ name }) => name)).toEqual(["large.png"]);
  expect(screen.queryByRole("button", { name: /^Remove/ })).toBeNull();
  await waitFor(() => (arrive(), expect(references().sort()).toEqual(["large.png", "small.png"])));
  await waitFor(() => expect(store.waitingCount).toBe(0));
  expect(store.notice?.text).toBe("Did “Capture an idea” again.");
  // And again, with both of them there.
  store.projectOnScreen = film.id;
  press("undo");
  expect(films()).toEqual([]);
});

it("sends no file twice that had its place in the film when he pressed", async () => {
  const at = show(<IdeaBox />);
  type("A lamp that hums.");
  attach(new File(["small"], "small.png", { type: "image/png" }));
  fireEvent.submit(box().form as HTMLFormElement);
  at.unmount();
  const [film] = store.list("project");
  if (!film) throw new Error("There is no film.");
  store.projectOnScreen = film.id;
  // The moment between its place in the film and the end of its upload.
  let isBetween = false;
  const stop = store.subscribe(() => {
    if (isBetween || references().length === 0 || store.uploads.waitingFor(film.id).length === 0) return;
    isBetween = true;
    // A key comes after the step is made, and not in the middle of it.
    queueMicrotask(() => undoCommands(store).find((one) => one.id === "undo")?.run());
  });
  await waitFor(() => expect(isBetween).toBe(true));
  stop();
  await waitFor(() => expect(films()).toEqual([]));
  press("redo");
  expect(films()).toEqual(["A lamp that hums."]);
  expect(references()).toEqual(["small.png"]);
  expect(store.uploads.waitingFor(film.id)).toEqual([]);
});

it("is for the same product as before", async () => {
  // In the capture sheet over a product's page, so the idea is for that one, whatever it names.
  go("/products/wt");
  const sheet = show(<IdeaBox />);
  type("Like ALM, but smaller");
  expect(screen.getByRole("button", { name: "What it is for: for Whistle-Stop" })).toBeTruthy();
  fireEvent.submit(box().form as HTMLFormElement);
  sheet.unmount();
  press("undo");
  go("/");
  home();
  expect(screen.getByRole("button", { name: "What it is for: for Whistle-Stop" })).toBeTruthy();
  // It survives a reload like the words do.
  cleanup();
  home();
  expect(screen.getByRole("button", { name: "What it is for: for Whistle-Stop" })).toBeTruthy();
});

it("goes after what he asked the crew for since", async () => {
  const id = send("A lamp that hums.");
  await waitFor(() => expect(store.waitingCount).toBe(0));
  await studio.write({ label: "Leave a note", ops: [{ op: "create", kind: "note", id: "n1", projectId: id, data: { body: "Warmer", state: "draft", source: "agent", target: {} } }] }, { type: "agent", name: "Crew" });
  await waitFor(() => expect(store.get("note", "n1")).toBeTruthy());
  press("undo");
  expect(store.get("note", "n1")).toBeUndefined();
  expect(films()).toEqual(["A lamp that hums."]);
  press("undo");
  expect(films()).toEqual([]);
});

it("goes after what he did since, and after the script once there is one", async () => {
  const id = send("A lamp that hums.");
  act(() => void store.change("Rename", (tx) => tx.patch("project", id, { title: "Hum" })));
  press("undo");
  expect(store.get("project", id)?.data.title).toBe("A lamp that hums");
  await waitFor(() => expect(store.waitingCount).toBe(0));
  await studio.write({ label: "Write the script", ops: [{ op: "create", kind: "scene", id: "s1", projectId: id, data: { order: "a0", title: "Hum", status: "open", action: "", sound: "" } }] }, { type: "agent", name: "Writers" });
  await waitFor(() => expect(store.get("scene", "s1")).toBeTruthy());
  press("undo");
  expect(store.get("scene", "s1")).toBeUndefined();
  expect(films()).toEqual(["A lamp that hums."]);
});

it("goes after the memes once they are there", async () => {
  const at = show(<IdeaBox />);
  type("The grass was fine");
  fireEvent.click(screen.getByRole("radio", { name: "Meme" }));
  fireEvent.submit(box().form as HTMLFormElement);
  at.unmount();
  const [film] = store.list("project");
  if (!film) throw new Error("There is no meme.");
  store.projectOnScreen = film.id;
  await waitFor(() => expect(store.waitingCount).toBe(0));
  const cut = { name: "Fine", number: 1, status: "draft", basis: {}, format: { width: 1080, height: 1080, fps: 24 }, sections: [{ id: "a", type: "card", frames: 48, template: "title", text: { title: "Fine" } }], mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -16 } };
  await studio.write({ label: "Three memes", ops: [{ op: "create", kind: "cut", id: "m1", projectId: film.id, data: cut }] }, { type: "agent", name: "Writers" });
  await waitFor(() => expect(store.get("cut", "m1")).toBeTruthy());
  press("undo");
  expect(store.get("cut", "m1")).toBeUndefined();
  expect(films()).toEqual(["The grass was fine"]);
  press("undo");
  expect(films()).toEqual([]);
  home();
  expect(box().value).toBe("The grass was fine");
});

it("names the key that brings it back, on the page of a film that went", async () => {
  const id = send("A lamp that hums.");
  press("undo");
  show(<ProjectScreen place={{ kind: "project", id, room: "rough-cut", at: {} }} onCrew={vi.fn()} />);
  expect(screen.getByText("You took this project back. Cmd+Shift+Z brings it again.")).toBeTruthy();
});
