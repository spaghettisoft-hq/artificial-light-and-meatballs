import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noteOn } from "../cards/keep";
import { openMemos } from "../memo";
import { RATE } from "../memo/sound";
import { Off } from "../cast/Off";
import { IdeaBox } from "../home/IdeaBox";
import { type EntityOf } from "../protocol";
import { go } from "../shell/router";
import { RequestError, type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { Caller, PAGE, SPLICEY } from "./caller";
import { Splicey } from ".";
import { turnSplicey } from "./switch";

let studio: FakeStudio;
let store: Store;
let over: ((isOver: boolean) => void) | undefined;
let hear: ((samples: Int16Array<ArrayBuffer>) => void) | undefined;
const closing: (() => void)[] = [];

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {} });
  localStorage.clear();
  ({ store, studio } = await openFilm([{ id: "s1", title: "The kitchen" }]));
  closing.push(await openMemos(store, `splicey-${Math.random()}`, async ({ onSound, onOver }) => {
    hear = onSound;
    over = onOver;
    return { stop: () => (hear = undefined) };
  }), () => store.close());
  go(`/p/${PROJECT}/rough-cut`);
});
afterEach(() => {
  cleanup();
  for (const close of closing.splice(0)) close();
  Reflect.deleteProperty(navigator, "mediaDevices");
  go("/");
});

const page = (more?: React.ReactNode) => render(<StoreProvider store={store}>{more}<Splicey /></StoreProvider>);
/** The page, and he is on call. */
async function show(more?: React.ReactNode): Promise<void> {
  page(more);
  await screen.findByRole("button", { name: "Call Splicey" });
}
const him = () => screen.queryByRole("region", { name: "Splicey" });
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Tell Splicey" });
const alt = { key: "Alt", code: "AltLeft", altKey: true };
const down = () => void fireEvent.keyDown(document.activeElement ?? window, alt);
const up = () => void fireEvent.keyUp(document.activeElement ?? window, { ...alt, altKey: false });
const jobs = (type: string) => [...studio.entities.values()].filter((each): each is EntityOf<"job"> => each.kind === "job" && each.data.type === type && each.data.input.prompt !== "");

async function hold(): Promise<void> {
  down();
  await waitFor(() => expect(him()?.querySelector("[data-mood=looking]")).toBeTruthy());
}
async function say(text: string): Promise<void> {
  const sound = Int16Array.from({ length: 5.2 * RATE }, (_, index) => (index < RATE ? 6000 * Math.sin(index / 9) : 0));
  act(() => {
    for (let at = 0; at < sound.length; at += 2000) hear?.(sound.slice(at, at + 2000));
  });
  await waitFor(() => expect(jobs("transcribe").some(({ data }) => data.status === "queued")).toBe(true));
  await finish(jobs("transcribe").find(({ data }) => data.status === "queued")!, { text });
}
const finish = (job: EntityOf<"job">, result: object) => act(async () => void (await studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: 99, patch: { status: "succeeded", result } }] })));
async function asked(): Promise<EntityOf<"job">> {
  await waitFor(() => expect(jobs("crew")).toHaveLength(1));
  return jobs("crew")[0]!;
}

it("is there from the start, and nowhere once he is turned off", async () => {
  const { unmount } = page();
  await screen.findByRole("button", { name: "Call Splicey" });
  unmount();
  turnSplicey(false);
  page();
  expect(screen.queryByRole("button", { name: "Call Splicey" })).toBeNull();
  down();
  up();
  expect(him()).toBeNull();
});

it("comes while the key is held, and letting go sends what was said", async () => {
  await show();
  await hold();
  await say("Make the pot bigger.");
  expect(within(him()!).getByText("Make the pot bigger.")).toBeTruthy();
  up();
  const job = await asked();
  expect(job.projectId).toBeNull();
  expect(job.data.input).toMatchObject({ prompt: "Make the pot bigger.", context: { ask: "splicey", step: "say", page: PAGE, map: { projectId: PROJECT, page: `/p/${PROJECT}/rough-cut` }, marks: [], pictures: [] } });
  await finish(job, { reply: "It is bigger.", changeIds: ["c1"], offers: [{ label: "Even bigger" }, { label: "Too big" }], about: [] });
  expect(await screen.findByText("It is bigger.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "Even bigger" }));
  await waitFor(() => expect(jobs("crew").map(({ data }) => data.input.prompt)).toEqual(["Make the pot bigger.", "Even bigger"]));
});

it("goes home again when nothing was said", async () => {
  await show();
  await hold();
  up();
  await waitFor(() => expect(him()).toBeNull());
  expect(jobs("crew")).toEqual([]);
});

it("does not come for a letter that is typed with the key, or a click", async () => {
  await show();
  down();
  fireEvent.keyDown(window, { key: "ß", code: "KeyS", altKey: true });
  up();
  down();
  fireEvent.pointerDown(document.body);
  await new Promise((resolve) => setTimeout(resolve, 260));
  up();
  expect(him()).toBeNull();
});

it("leaves the key to a field that has a microphone", async () => {
  await show(<IdeaBox />);
  down();
  await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" }).placeholder).toBe("I’m listening."));
  expect(him()).toBeNull();
  up();
});

it("stays after two taps, takes typed words, and goes with Escape", async () => {
  await show();
  down();
  up();
  down();
  up();
  await waitFor(() => expect(document.activeElement).toBe(field()));
  await userEvent.type(field(), "Louder");
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(him()).toBeNull());
  // Not sent, and not lost either.
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  expect(field().value).toBe("Louder");
  await userEvent.type(field(), " music{Enter}");
  expect((await asked()).data.input.prompt).toBe("Louder music");
  expect(field().value).toBe("");
});

it("does not come back with words that were sent home with him", async () => {
  await show();
  await hold();
  const sound = Int16Array.from({ length: RATE }, (_, index) => 6000 * Math.sin(index / 9));
  act(() => {
    for (let at = 0; at < sound.length; at += 2000) hear?.(sound.slice(at, at + 2000));
  });
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(him()).toBeNull());
  up();
  await new Promise((resolve) => setTimeout(resolve, 100));
  for (const job of jobs("transcribe")) await finish(job, { text: "Never mind." });
  expect(noteOn(SPLICEY).heard).toEqual([]);
});

it("comes back with the answer when the director sent him home in the meantime", async () => {
  await show();
  await hold();
  await say("Shorter.");
  up();
  const job = await asked();
  await waitFor(() => expect(him()).not.toBeNull());
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(him()).toBeNull());
  await finish(job, { reply: "Two seconds shorter.", offers: [], about: [], changeIds: [] });
  expect(await screen.findByText("Two seconds shorter.")).toBeTruthy();
  // Reading comes first, and what the director does after that sends him home.
  fireEvent.pointerDown(document.body);
  expect(him()).not.toBeNull();
  const now = performance.now();
  const later = vi.spyOn(performance, "now").mockReturnValue(now + 5000);
  fireEvent.pointerDown(document.body);
  later.mockRestore();
  await waitFor(() => expect(him()).toBeNull());
});

it("hears what is said to him after he came back with an answer", async () => {
  await show();
  await hold();
  await say("Shorter.");
  up();
  const job = await asked();
  await userEvent.keyboard("{Escape}");
  await finish(job, { reply: "Two seconds shorter.", offers: [], about: [], changeIds: [] });
  await screen.findByText("Two seconds shorter.");
  await userEvent.click(within(him()!).getByRole("button", { name: "Talk" }));
  await say("One more second.");
  expect(within(him()!).getByText("One more second.")).toBeTruthy();
});

it("sends typed words once, also with the key", async () => {
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  await userEvent.type(field(), "Louder");
  down();
  up();
  expect((await asked()).data.input.prompt).toBe("Louder");
  expect(field().value).toBe("");
  act(() => field().blur());
  expect(field().value).toBe("");
});

it("cuts in with the key while ALM talks, and sends nothing", async () => {
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  await waitFor(() => expect(hear).toBeDefined());
  await userEvent.type(field(), "Louder");
  act(() => over?.(true));
  down();
  up();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(him()).not.toBeNull();
  expect(field().value).toBe("Louder");
  expect(jobs("crew")).toEqual([]);
});

const mark = { id: "m1", at: 1, points: [[0.1, 0.1], [0.2, 0.2]] as [number, number][], shape: "circle" as const, box: { x: 0.1, y: 0.1, w: 0.1, h: 0.1 } };

it("asks what a mark is about, and sends both together", async () => {
  const caller = new Caller(store);
  closing.push(() => caller.close());
  caller.call();
  caller.mark(mark);
  caller.send();
  await waitFor(() => expect(caller.now.word).toBe("I see it. What about it?"));
  expect(jobs("crew")).toEqual([]);
  caller.type("Away with it.");
  caller.send();
  const { data } = await asked();
  expect(data.input.prompt).toContain("Away with it.");
  expect(data.input.context).toMatchObject({ marks: [{ mark: 1, shape: "circle" }] });
  // It stays on the page it was made on until there is an answer.
  expect(caller.now.turn?.marks.filter(caller.isHere)).toHaveLength(1);
  go("/projects");
  expect(caller.now.turn?.marks.filter(caller.isHere)).toHaveLength(0);
});

it("works on every page", async () => {
  go("/projects");
  const caller = new Caller(store);
  closing.push(() => caller.close());
  caller.call();
  caller.type("Show me the newest.");
  caller.send();
  expect((await asked()).data.input).toMatchObject({ prompt: "Show me the newest.", context: { map: { page: "/projects", title: "The page Projects." } } });
});

it("wakes him when he is called, before anything is said", async () => {
  await show();
  await hold();
  const first = () => [...studio.entities.values()].flatMap((each) => (each.kind === "job" && each.data.type === "crew" ? [each.data.input] : []));
  await waitFor(() => expect(first()).toEqual([{ prompt: "", context: { ask: "splicey", step: "open", page: PAGE } }]));
  up();
});

it("shows the answer as he says it, can be stopped, and takes all of it back", async () => {
  await show();
  await hold();
  await say("Shorter.");
  up();
  const job = await asked();
  expect(await screen.findByText("Let me look")).toBeTruthy();
  act(() => store.said.hear({ jobId: "another", reply: "Not this one." }));
  act(() => store.said.hear({ jobId: job.id, reply: "", doing: "Reading scene 5" }));
  expect(screen.getByText("Reading scene 5")).toBeTruthy();
  act(() => store.said.hear({ jobId: job.id, reply: "I’d cut" }));
  act(() => store.said.hear({ jobId: job.id, reply: "I’d cut the last line." }));
  // Somebody talks to him on the phone at the same time.
  act(() => store.said.hear({ jobId: "another", reply: "Not this one." }));
  expect(screen.getByText("I’d cut the last line.")).toBeTruthy();
  expect(screen.queryByText("Not this one.")).toBeNull();
  const stop = vi.spyOn(store.api, "cancelJob").mockResolvedValue([]);
  await userEvent.click(screen.getByRole("button", { name: "Stop" }));
  expect(stop).toHaveBeenCalledWith(job.id);
  await finish(job, { reply: "I cut the last line.", offers: [], about: [], changeIds: ["c1"] });
  const undo = vi.spyOn(store.api, "undoJob").mockResolvedValueOnce({ kind: "conflict", fields: [], entities: [] }).mockResolvedValueOnce({ kind: "retry" }).mockResolvedValue({ kind: "accepted", entities: [] });
  await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(store.notice?.text).toBe("Some of it changed again since, so undo left all of it alone.");
  expect(screen.queryByText("Taken back")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Undo" }));
  expect(await screen.findByText("Taken back")).toBeTruthy();
  // The answer to the second got lost, and it went again as the same one.
  const [, second, third] = undo.mock.calls;
  expect(third).toEqual([job.id, { id: expect.any(String), changeIds: [] }]);
  expect(third).toEqual(second);
});

it("offers no Undo when nothing changed, and says nothing of a turn that was cut short", async () => {
  await show();
  await hold();
  await say("Shorter.");
  up();
  const first = await asked();
  await hold();
  await say("No, longer.");
  up();
  await waitFor(() => expect(jobs("crew")).toHaveLength(2));
  await finish(first, { reply: "I cut", offers: [], about: [], changeIds: [], isCutShort: true });
  await finish(jobs("crew")[1]!, { reply: "Which scene?", offers: [], about: [], changeIds: [] });
  expect(await screen.findByText("Which scene?")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(store.notice?.text ?? "").not.toContain("I cut");
});

it("leaves out what was drawn on another page", async () => {
  const caller = new Caller(store);
  closing.push(() => caller.close());
  go("/projects");
  caller.call();
  caller.mark(mark);
  go(`/p/${PROJECT}/rough-cut`);
  caller.mark({ ...mark, id: "m2", shape: "arrow" });
  caller.type("This one.");
  caller.send();
  const { data } = await asked();
  expect(data.input.context).toMatchObject({ marks: [{ mark: 1, shape: "arrow" }] });
});

it("takes back with one Undo what the page did for him too", async () => {
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockResolvedValue();
  const undo = vi.spyOn(store.api, "undoJob").mockResolvedValue({ kind: "accepted", entities: [] });
  await show(<button type="button" onClick={() => store.change("Say yes", (tx) => tx.patch("scene", "s1", { status: "approved" }))}>Approve</button>);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  await userEvent.type(field(), "Approve it.{Enter}");
  const job = await asked();
  act(() => store.asks.hear({ id: "a1", jobId: job.id, page: PAGE, ask: { do: "press", name: "approve" } }));
  await waitFor(() => expect(store.api.answerAsk).toHaveBeenCalledWith("a1", { page: PAGE, words: "Approve it.", answer: expect.objectContaining({ isDone: true }) }));
  const { changeId } = store.steps.at(-1)!;
  await finish(job, { reply: "Approved.", offers: [], about: [], changeIds: [] });
  await userEvent.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(undo).toHaveBeenCalledWith(job.id, { id: expect.any(String), changeIds: [changeId] }));
  expect(store.steps.some((step) => step.changeId === changeId)).toBe(false);
  vi.restoreAllMocks();
});

const png = (name = "photo.png") => new File([name], name, { type: "image/png" });
const text = (data: string) => ({ types: ["Files"], getData: () => data });
/** Whether anybody took it. */
function paste(target: Element, files: File[], words = ""): boolean {
  const event = createEvent.paste(target, { clipboardData: { files, ...text(words) } });
  fireEvent(target, event);
  return event.defaultPrevented;
}
const given = () => screen.queryAllByRole("img", { name: /^Picture \d$/ }).length;

it("comes with a picture that is pasted where nothing wants it, and asks what it is for", async () => {
  await show();
  expect(paste(document.body, [png("coat.png")])).toBe(true);
  expect(await screen.findByText("What should I do with it?")).toBeTruthy();
  expect(given()).toBe(1);
  expect(hear).toBeUndefined();
  await waitFor(() => expect(document.activeElement).toBe(field()));
  await userEvent.type(field(), "Give Nonna this coat.{Enter}");
  const { data } = await asked();
  const id = [...studio.entities.values()].find((each) => each.kind === "asset")?.id;
  expect(data.input).toMatchObject({ prompt: "Give Nonna this coat.", context: { pictures: [id] } });
});

it("sends nothing before the studio has the picture", async () => {
  let go: () => void = () => undefined;
  const { upload } = store.api;
  vi.spyOn(store.api, "upload").mockImplementationOnce(async (...all) => {
    await new Promise<void>((resolve) => (go = resolve));
    return upload.apply(store.api, all);
  });
  await show();
  paste(document.body, [png()]);
  await userEvent.type(await screen.findByRole("textbox", { name: "Tell Splicey" }), "This one.{Enter}");
  expect(await screen.findByText("One moment, your picture is on its way")).toBeTruthy();
  expect(jobs("crew")).toEqual([]);
  go();
  expect((await asked()).data.input.context).toMatchObject({ pictures: [expect.any(String)] });
});

it("leaves text to a text, and a picture to whatever wants it", async () => {
  const took = vi.fn();
  await show(
    <>
      <textarea aria-label="A text" />
      <div data-testid="kit" onPaste={(event) => (event.preventDefault(), took())} onDrop={(event) => (event.preventDefault(), took())} />
    </>,
  );
  const words = screen.getByRole("textbox", { name: "A text" });
  words.focus();
  expect(paste(words, [png("table.png")], "Row 1")).toBe(false);
  paste(screen.getByTestId("kit"), [png()]);
  fireEvent.drop(screen.getByTestId("kit"), { dataTransfer: { files: [png()], ...text("") } });
  // One page listens on the window, and came after him.
  const late = (event: Event) => (event.preventDefault(), took());
  window.addEventListener("paste", late);
  paste(document.body, [png()]);
  window.removeEventListener("paste", late);
  expect(took).toHaveBeenCalledTimes(3);
  expect(him()).toBeNull();
  // A file from the Finder has its name as text, and no text wants a picture.
  expect(paste(words, [png("two.png")], "two.png")).toBe(true);
  await waitFor(() => expect(given()).toBe(1));
});

it("comes to meet a file that is dragged over the page, and takes it", async () => {
  await show();
  const dataTransfer = { files: [png()], ...text("") };
  fireEvent.dragOver(document.body, { dataTransfer });
  await waitFor(() => expect(him()?.querySelector("[data-mood=coming]")).toBeTruthy());
  // Carried off again.
  await waitFor(() => expect(him()).toBeNull());
  fireEvent.dragOver(document.body, { dataTransfer });
  fireEvent.drop(document.body, { dataTransfer });
  await waitFor(() => expect(given()).toBe(1));
  await userEvent.click(screen.getByRole("button", { name: "Take off picture 1" }));
  expect(given()).toBe(0);
  // A picture of the page itself is on its way somewhere else.
  await userEvent.keyboard("{Escape}");
  fireEvent.dragStart(document.body, { dataTransfer });
  fireEvent.dragOver(document.body, { dataTransfer });
  fireEvent.drop(document.body, { dataTransfer });
  fireEvent.dragEnd(document.body, { dataTransfer });
  await waitFor(() => expect(him()).toBeNull());
});

it("says that a picture couldn't be used, and sends nothing as if it were there", async () => {
  await show();
  vi.spyOn(store.api, "upload").mockRejectedValueOnce(new RequestError(415, "ALM can’t read this kind."));
  paste(document.body, [png()]);
  await userEvent.type(await screen.findByRole("textbox", { name: "Tell Splicey" }), "This is");
  await screen.findByText(/Your picture couldn’t be used/);
  // He goes on typing, and may not have looked.
  await userEvent.type(field(), " Elon.{Enter}");
  expect(screen.getByText(/Your picture couldn’t be used/)).toBeTruthy();
  expect(jobs("crew")).toEqual([]);
  await userEvent.type(field(), "{Enter}");
  expect((await asked()).data.input.prompt).toBe("This is Elon.");
});

it("keeps what is pasted into his own field from the page", async () => {
  const took = vi.fn();
  const mine = (event: ClipboardEvent) => (event.preventDefault(), took());
  document.addEventListener("paste", mine);
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  expect(paste(field(), [png()])).toBe(true);
  document.removeEventListener("paste", mine);
  await waitFor(() => expect(given()).toBe(1));
  expect(took).not.toHaveBeenCalled();
});

it("takes files again after a picture of the page was dropped, and is gone from it", async () => {
  await show(<div data-testid="pile" />);
  const dataTransfer = { files: [png()], ...text("") };
  const pile = screen.getByTestId("pile");
  fireEvent.dragStart(pile, { dataTransfer });
  fireEvent.drop(pile, { dataTransfer });
  await new Promise((resolve) => setTimeout(resolve));
  expect(him()).toBeNull();
  fireEvent.drop(document.body, { dataTransfer });
  await waitFor(() => expect(given()).toBe(1));
});

it("sends the words also when the page can't be read", async () => {
  const caller = new Caller(store);
  closing.push(() => caller.close());
  const quiet = vi.spyOn(console, "error").mockReturnValue();
  caller.call();
  caller.mark(mark);
  caller.type("Away with it.");
  vi.spyOn(document.body, "querySelectorAll").mockImplementationOnce(() => { throw new Error("Unreadable."); });
  caller.send();
  expect((await asked()).data.input.prompt).toContain("Mark 1: a circle");
  expect(quiet).toHaveBeenCalled();
});

it("has the key over pictures to choose from, unless something is begun in their own field", async () => {
  const data = { sha256: "a", name: "a.png", mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  await studio.write({ label: "Draw", ops: [{ op: "create", kind: "asset", id: "face", projectId: null, data }] });
  await waitFor(() => expect(store.get("asset", "face")).toBeTruthy());
  await show(<Off asset={store.get("asset", "face")!} name="Surprised" onAgain={() => undefined} />);
  const own = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What is off about Surprised" });
  await hold();
  expect(own().placeholder).not.toBe("I’m listening.");
  await userEvent.keyboard("{Escape}");
  up();
  await waitFor(() => expect(him()).toBeNull());
  // With the caret in it the key is for it, and after its first word too.
  own().focus();
  down();
  await waitFor(() => expect(own().placeholder).toBe("I’m listening."));
  // A mark on the picture while he talks makes it the main one, and it goes on listening.
  await say("Older.");
  expect(own().value).toBe("Older.");
  expect(own().placeholder).toBe("I’m listening.");
  up();
  own().blur();
  down();
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Stop listening" })).toHaveLength(1));
  expect(him()).toBeNull();
  up();
});

const asCard = (type: string, props: object) => `{"op":"add","path":"/root","value":"a"}\n${JSON.stringify({ op: "add", path: "/elements/a", value: { type, props, children: [] } })}`;
async function ask(words: string): Promise<EntityOf<"job">> {
  const before = jobs("crew").length;
  await userEvent.type(field(), `${words}{Enter}`);
  await waitFor(() => expect(jobs("crew")).toHaveLength(before + 1));
  return jobs("crew").at(-1)!;
}

it("puts a card between his words, and shows nothing of it before it is whole", async () => {
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  const job = await ask("What else could she say?");
  const reply = `Try this.\n${asCard("PitchDiff", { sceneId: "s1", before: "My pot.", after: "Our pot." })}\nIt’s kinder.`;
  const says = () => him()!.querySelector(".splicey-says")!;
  for (const end of [reply.indexOf("{") + 9, reply.indexOf("My pot"), reply.lastIndexOf("}")]) {
    act(() => store.said.hear({ jobId: job.id, reply: reply.slice(0, end) }));
    expect(says().textContent).toBe("Try this.");
  }
  act(() => store.said.hear({ jobId: job.id, reply }));
  expect(within(him()!).getByRole("region", { name: "Suggested words" })).toBeTruthy();
  await finish(job, { reply, offers: [{ label: "Take it" }], about: [], changeIds: [] });
  await screen.findByRole("button", { name: "Take it" });
  expect([...says().children].map((each) => each.tagName)).toEqual(["P", "SECTION", "P"]);
  expect(says().textContent).not.toMatch(/[{}]/);
  await userEvent.click(screen.getByRole("button", { name: "Go to the scene" }));
  expect(him()).not.toBeNull();
});

it("still says what he is at while all he has is half a card", async () => {
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  const job = await ask("Who is she?");
  act(() => store.said.hear({ jobId: job.id, reply: '{"op":"add","path":"/ro' }));
  expect(screen.getByText("Let me look")).toBeTruthy();
});

it("opens the question about money outside of himself, and buys nothing", async () => {
  const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "", params: {}, referenceAssetIds: [] };
  const spends = [vi.spyOn(store.api, "askApproval"), vi.spyOn(store.api, "decideApproval"), vi.spyOn(store.api, "addToApproval")];
  const again = vi.spyOn(store.api, "quote").mockResolvedValue([]);
  await studio.write({ label: "Seed", ops: [
    { op: "create", kind: "shot", id: "pot", projectId: PROJECT, data: { sceneId: "s1", order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 } },
    { op: "create", kind: "job", id: "q", projectId: PROJECT, data: { type: "quote", input: { items: [{ shotId: "pot", recipe }] }, status: "succeeded", attempt: 1, result: { centicredits: [3100] } } },
  ] });
  await show();
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  await finish(await ask("What does it cost?"), { reply: `Here.\n${asCard("CostQuote", { quoteId: "q" })}`, offers: [], about: [], changeIds: [] });
  expect(await screen.findByText("31 credits")).toBeTruthy();
  // jsdom calls no dialog modal.
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selector: string) {
    return selector === ":modal" ? this instanceof HTMLDialogElement && this.open : matches.call(this, selector);
  });
  await userEvent.click(screen.getByRole("button", { name: "Review and approve" }));
  const dialog = await screen.findByRole("dialog", { name: "Shoot 1 shot" });
  expect(dialog.closest(".splicey")).toBeNull();
  // He goes home, so he isn’t in front of it, and it stays.
  await waitFor(() => expect(him()).toBeNull());
  await waitFor(() => expect(dialog.contains(screen.getByRole("button", { name: "Call Splicey" }))).toBe(true));
  expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(again).toHaveBeenCalledOnce());
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(dialog.isConnected).toBe(true);
  for (const spend of spends) expect(spend).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

it("counts a price as told only when he said it in words", async () => {
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  const answered = vi.spyOn(store.api, "answerAsk").mockResolvedValue();
  const bought = vi.fn();
  // It is not on the screen when the director speaks, so all that is known of the price is what he said.
  await show(<button type="button" data-press="Shoots it" data-cost="3100" onClick={bought}>Shoot</button>);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  const button = screen.getByRole("button", { name: "Shoot" });
  await userEvent.click(screen.getByRole("button", { name: "Call Splicey" }));
  const press = async (reply: string, id: string) => {
    await finish(await ask("What does it cost?"), { reply, offers: [], about: [], changeIds: [] });
    await waitFor(() => expect(him()!.querySelector(".splicey-says")!.textContent).not.toBe(""));
    button.hidden = true;
    const job = await ask("Yes.");
    button.hidden = false;
    act(() => store.asks.hear({ id, jobId: job.id, page: PAGE, ask: { do: "press", name: "shoot", centicredits: 3100 } }));
    await waitFor(() => expect(answered).toHaveBeenCalledWith(id, expect.anything()));
    const { answer } = answered.mock.lastCall![1];
    await finish(job, { reply: "Well.", offers: [], about: [], changeIds: [] });
    return answer;
  };
  expect(await press(`Here.\n${asCard("CostQuote", { quoteId: "gone", summary: "31 credits" })}`, "a1")).toMatchObject({ isDone: false, says: expect.stringContaining("hadn’t heard of 31 credits") });
  expect(bought).not.toHaveBeenCalled();
  expect(await press("It costs 31 credits.", "a2")).toMatchObject({ isDone: true });
  expect(bought).toHaveBeenCalledOnce();
  vi.restoreAllMocks();
});
