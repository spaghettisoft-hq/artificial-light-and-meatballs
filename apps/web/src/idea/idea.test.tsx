import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openMemos } from "../memo";
import { RATE } from "../memo/sound";
import { type DataOf, type EntityOf, newId } from "../protocol";
import { listenForKeys } from "../shell/commands";
import { go, here, projectHref } from "../shell/router";
import { rememberTyping } from "../shell/typing";
import { type Store, StoreProvider } from "../store";
import { keepLocal, readLocal } from "../store/local";
import { openFilm, PROJECT, type SceneSketch, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { ideaMark } from "../writers/idea-mark";
import WriteRoom from "../script/WriteRoom";
import { hasNewIdea, writeAgain } from "./changed";
import { IdeaChanged } from "./IdeaChanged";
import { LateWords } from "./LateWords";
import { bringBack } from "./said";

let store: Store;
let studio: FakeStudio;
let stop: (() => void)[] = [];
const LONG = `A talk show host is done with one guest, and turns to the camera. ${"She says something over the top. ".repeat(6)}\n\nHost: So how does it work?\nBruno: You press it.\nPercy: Then you talk.`;

async function film(more: Partial<DataOf<"project">> = {}, scenes: SceneSketch[] = []): Promise<void> {
  ({ store, studio } = await openFilm(scenes, { idea: LONG, stage: "idea", ...more }));
}
const show = (view?: string) => {
  go(projectHref(PROJECT, view ? { view } : {}, "script"));
  return render(<StoreProvider store={store}><WriteRoom projectId={PROJECT} /></StoreProvider>);
};
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "The idea" });
const jobs = (type: string) => store.list("job", PROJECT).filter(({ data }) => data.type === type);
const question = () => screen.queryByRole("group", { name: "The idea has changed" });

beforeEach(() => {
  localStorage.clear();
  stop = [listenForKeys(), rememberTyping()];
});
afterEach(() => {
  cleanup();
  for (const each of stop) each();
  store.close();
  go("/");
});

describe("a film's idea", () => {
  it("is what he comes back to when nobody has begun on it, as he left it, and starts the writers from there", async () => {
    await film();
    show();
    expect(field().value).toBe(LONG);
    expect(here()).toMatchObject({ at: { view: "idea" } });
    await userEvent.click(field());
    field().setSelectionRange(LONG.length, LONG.length);
    await userEvent.keyboard("{Enter}Host: Over.");
    expect(store.get("project", PROJECT)?.data.idea).toBe(`${LONG}\nHost: Over.`);
    await userEvent.click(screen.getByRole("button", { name: /^Start the writers/ }));
    await waitFor(() => expect(jobs("pitch")).toHaveLength(1));
    expect(jobs("pitch")[0]?.data.input).toMatchObject({ round: 1, run: expect.any(String), ideaMark: ideaMark(`${LONG}\nHost: Over.`) });
    // He stays in Script, and reads along.
    expect(here()).toMatchObject({ room: "script" });
    expect(here()).not.toHaveProperty("at.view");
    expect(await screen.findAllByText("Waiting for a turn")).toHaveLength(3);
  });

  it("leaves a short one over the empty script", async () => {
    await film({ idea: "A lamp hums." });
    show();
    expect(screen.getByRole("textbox", { name: "First line" })).toBeTruthy();
  });

  it("asks once whether they should write again, when he is out of the text, and a yes keeps what they wrote", async () => {
    await film();
    show("idea");
    await userEvent.click(screen.getByRole("button", { name: /^Start the writers/ }));
    await waitFor(() => expect(jobs("pitch")).toHaveLength(1));
    const [first] = jobs("pitch");
    const pitch = { round: 1, writer: { vendor: "anthropic", model: "m" }, title: "Hum", premise: "", lines: [{ id: "l1", text: "Over.", kept: true }], why: "", status: "ready" };
    await studio.write({ label: "Wrote", ops: [{ op: "create", kind: "pitch", id: "x1", projectId: PROJECT, data: pitch }, { op: "patch", id: first!.id, baseRev: first!.rev, patch: { status: "succeeded" } }] });
    await waitFor(() => expect(store.get("pitch", "x1")).toBeDefined());
    act(() => go(projectHref(PROJECT, { view: "idea" }, "script")));
    expect(question()).toBeNull();
    // A space more is the same idea.
    await userEvent.click(field());
    await userEvent.keyboard(" ");
    act(() => field().blur());
    expect(question()).toBeNull();
    await userEvent.click(field());
    await userEvent.keyboard("And it snows.");
    // Not while he writes.
    expect(hasNewIdea(store, PROJECT)).toBe(true);
    if (document.hasFocus()) expect(question()).toBeNull();
    act(() => field().blur());
    expect(question()).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Write again" }));
    await waitFor(() => expect(jobs("pitch")).toHaveLength(2));
    expect(jobs("pitch").map(({ data }) => data.input.round)).toEqual([1, 2]);
    expect(store.get("pitch", "x1")?.data).toMatchObject({ status: "ready", title: "Hum" });
    expect(hasNewIdea(store, PROJECT)).toBe(false);
  });

  it("only gets new pitches once there is a script, and nothing goes on into that by itself", async () => {
    await film({ stage: "board" }, [{ id: "s1", title: "Studio", beats: [{ id: "b1", line: "Over." }] }]);
    await studio.write({ label: "Round", ops: [{ op: "create", kind: "job", id: "00-j1", projectId: PROJECT, data: { type: "pitch", input: { round: 1, writers: [], run: "r1", ideaMark: ideaMark("An older one.") }, status: "succeeded", attempt: 1 } }] });
    await waitFor(() => expect(hasNewIdea(store, PROJECT)).toBe(true));
    render(<StoreProvider store={store}><IdeaChanged projectId={PROJECT} /></StoreProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Write again" }));
    await waitFor(() => expect(jobs("pitch")).toHaveLength(2));
    expect(jobs("pitch").map(({ data }) => data.input.run).sort()).toEqual(["r1", undefined]);
    expect(here()).toMatchObject({ room: "script", at: { view: "pitches" } });
    expect(store.list("scene", PROJECT)).toHaveLength(1);
  });

  it("takes no for an answer until he changes it again, and says nothing about rounds it can't know about", async () => {
    await film();
    await studio.write({ label: "Round", ops: [{ op: "create", kind: "job", id: "00-j1", projectId: PROJECT, data: { type: "pitch", input: { round: 1, writers: [] }, status: "succeeded", attempt: 1 } }] });
    await waitFor(() => expect(jobs("pitch")).toHaveLength(1));
    expect(hasNewIdea(store, PROJECT)).toBe(false);
    await studio.write({ label: "Round", ops: [{ op: "create", kind: "job", id: "00-j2", projectId: PROJECT, data: { type: "pitch", input: { round: 2, writers: [], ideaMark: ideaMark("An older one.") }, status: "succeeded", attempt: 1 } }] });
    await waitFor(() => expect(hasNewIdea(store, PROJECT)).toBe(true));
    render(<StoreProvider store={store}><IdeaChanged projectId={PROJECT} /></StoreProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Leave it" }));
    expect(question()).toBeNull();
    act(() => store.edit("project", PROJECT, "idea", `${LONG} And it snows.`));
    await waitFor(() => expect(question()).not.toBeNull());
    await settled(store);
    expect(jobs("pitch")).toHaveLength(2);
  });

  it("has what he said just before the page was killed, once, and never over a newer text", async () => {
    await film();
    const key = `alm.idea-said.${PROJECT}`;
    keepLocal(key, JSON.stringify({ before: LONG, after: `${LONG} He nods.` }));
    bringBack(store, PROJECT);
    expect(store.get("project", PROJECT)?.data.idea).toBe(`${LONG} He nods.`);
    await waitFor(() => expect(readLocal(key)).toBeNull());
    keepLocal(key, JSON.stringify({ before: LONG, after: `${LONG} He nods.` }));
    act(() => store.edit("project", PROJECT, "idea", "Another one."));
    bringBack(store, PROJECT);
    expect(store.get("project", PROJECT)?.data.idea).toBe("Another one.");
    await waitFor(() => expect(readLocal(key)).toBeNull());
  });
});

it("is one press away from the script, and back", async () => {
  await film({ stage: "board" }, [{ id: "s1", title: "Studio", beats: [{ id: "b1", line: "Over." }] }]);
  show();
  await userEvent.click(await screen.findByRole("button", { name: "Idea" }));
  expect(field().value).toBe(LONG);
  expect(screen.queryByRole("button", { name: /^Start the writers/ })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Back to the script" }));
  expect(here()).toMatchObject({ kind: "project", room: "script" });
  expect(screen.queryByRole("textbox", { name: "The idea" })).toBeNull();
});

it("lets a round that nothing can stop end first, and never begins a second one beside it", async () => {
  await film({ stage: "board" }, [{ id: "s1", title: "Studio", beats: [{ id: "b1", line: "Over." }] }]);
  const job = { type: "pitch", input: { round: 1, writers: [], ideaMark: ideaMark("An older one.") }, status: "running", attempt: 1 };
  await studio.write({ label: "Round", ops: [{ op: "create", kind: "job", id: "00-j1", projectId: PROJECT, data: job }] });
  await waitFor(() => expect(hasNewIdea(store, PROJECT)).toBe(true));
  render(<StoreProvider store={store}><IdeaChanged projectId={PROJECT} /></StoreProvider>);
  expect(question()?.textContent).toContain("Once they are done they can write again.");
  expect(screen.queryByRole("button", { name: "Write again" })).toBeNull();
  await writeAgain(store, PROJECT);
  expect(jobs("pitch")).toHaveLength(1);
  await studio.write({ label: "Done", ops: [{ op: "patch", id: "00-j1", baseRev: 1, patch: { status: "succeeded" } }] });
  await userEvent.click(await screen.findByRole("button", { name: "Write again" }));
  await waitFor(() => expect(jobs("pitch")).toHaveLength(2));
});

describe("an idea he tells", () => {
  let hear: ((samples: Int16Array<ArrayBuffer>) => void) | undefined;
  const say = () => act(() => {
    const sound = Int16Array.from({ length: 3 * RATE }, (_, index) => (index < RATE ? 6000 * Math.sin(index / 9) : 0));
    for (let at = 0; at < sound.length; at += 2000) hear?.(sound.slice(at, at + 2000));
  });
  const hears = async (text: string) => {
    const next = () => [...studio.entities.values()].find((each): each is EntityOf<"job"> => each.kind === "job" && each.data.status === "queued" && each.data.type === "transcribe");
    await waitFor(() => expect(next()).toBeDefined());
    const job = next()!;
    await act(async () => void (await studio.write({ label: "Done", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch: { status: "succeeded", result: { text } } }] })));
  };
  const idea = () => store.get("project", PROJECT)?.data.idea;

  beforeEach(async () => {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {} });
    document.documentElement.setAttribute("data-touch", "");
    await film();
    await studio.write({ label: "Round", ops: [{ op: "create", kind: "job", id: "00-j1", projectId: PROJECT, data: { type: "pitch", input: { round: 1, writers: [], ideaMark: ideaMark(LONG) }, status: "succeeded", attempt: 1 } }] });
    await waitFor(() => expect(jobs("pitch")).toHaveLength(1));
    stop.push(await openMemos(store, newId(), async ({ onSound }) => {
      hear = onSound;
      return { stop: () => (hear = undefined) };
    }));
  });
  afterEach(() => {
    document.documentElement.removeAttribute("data-touch");
    Reflect.deleteProperty(navigator, "mediaDevices");
  });
  const room = (isOnPage: boolean) => <StoreProvider store={store}><LateWords projectId={PROJECT} />{isOnPage ? <WriteRoom projectId={PROJECT} /> : <IdeaChanged projectId={PROJECT} />}</StoreProvider>;

  it("is all there before ALM asks, so nobody writes from half of it", async () => {
    go(projectHref(PROJECT, { view: "idea" }, "script"));
    render(room(true));
    await userEvent.click(screen.getByRole("button", { name: "Talk" }));
    await waitFor(() => expect(hear).toBeDefined());
    say();
    say();
    await hears("And it snows.");
    await waitFor(() => expect(idea()).toBe(`${LONG} And it snows.`));
    expect(hasNewIdea(store, PROJECT)).toBe(true);
    // He is still talking, and then his last words are on their way.
    expect(question()).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Stop listening" }));
    expect(question()).toBeNull();
    await hears("Inside.");
    await waitFor(() => expect(question()).not.toBeNull());
    expect(idea()).toBe(`${LONG} And it snows. Inside.`);
  });

  it("keeps the first words of a film that had none, though he has left the page", async () => {
    store.change("A link only", (tx) => tx.patch("project", PROJECT, { idea: null }));
    expect(idea()).toBeUndefined();
    go(projectHref(PROJECT, { view: "idea" }, "script"));
    const page = render(room(true));
    await userEvent.click(screen.getByRole("button", { name: "Talk" }));
    await waitFor(() => expect(hear).toBeDefined());
    say();
    page.rerender(room(false));
    await hears("a lamp hums.");
    await waitFor(() => expect(idea()).toBe("A lamp hums."));
  });

  it("gets its last words too when he has left the page, once", async () => {
    go(projectHref(PROJECT, { view: "idea" }, "script"));
    const page = render(room(true));
    await userEvent.click(screen.getByRole("button", { name: "Talk" }));
    await waitFor(() => expect(hear).toBeDefined());
    say();
    page.rerender(room(false));
    expect(question()).toBeNull();
    await hears("And it snows.");
    await waitFor(() => expect(idea()).toBe(`${LONG} And it snows.`));
    await waitFor(() => expect(question()).not.toBeNull());
    page.rerender(room(true));
    expect(field().value).toBe(`${LONG} And it snows.`);
    expect(idea()).toBe(`${LONG} And it snows.`);
  });
});
