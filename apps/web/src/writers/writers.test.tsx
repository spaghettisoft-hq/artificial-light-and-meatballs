import { File as NodeFile } from "node:buffer";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type DataOf, type Entity, newId } from "../protocol";
import { App } from "../shell/App";
import { listenForKeys } from "../shell/commands";
import { registerFinders } from "../shell/finders";
import { go, here, projectHref } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { askCrew } from "../crew/ask";
import { landEarlyKeeps } from "./early";

const FILM = "p1";
const MOD = /Mac/.test(navigator.userAgent) ? "Meta" : "Control";
let studio: FakeStudio;
let store: Store;
let stop: (() => void)[];

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
    this.open = false;
  };
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  go("/");
  stop = [listenForKeys(), registerFinders()];
  studio = new FakeStudio();
  await agent([
    ["project", FILM, { type: "commercial", title: "Lost", idea: "It comes back.", stage: "writing", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, null],
    ["scene", "s1", { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" }],
    ["beat", "b1", { sceneId: "s1", order: "a0", speaker: "Man", line: "I didn’t lose it.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] }],
  ]);
});

afterEach(() => {
  for (const each of stop) each();
  store.close();
});

type New = [kind: string, id: string, data: object, projectId?: string | null];
/** Something an agent makes. */
async function agent(made: New[], label = "Seed"): Promise<void> {
  await studio.write({ label, ops: made.map(([kind, id, data, projectId = FILM]) => ({ op: "create", kind, id, projectId, data: { ...data } })) });
}
async function patch(id: string, fields: object, label = "Changed it"): Promise<string> {
  const change = newId();
  await studio.write({ id: change, label, ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: { ...fields } }] });
  return change;
}

async function open(href: string): Promise<void> {
  store = await Store.open({ database: `writers-${newId()}`, api: new Api((path, init) => studio.fetch(path, init)), pauseMs: 50 });
  store.start();
  stop.push(landEarlyKeeps(store));
  await waitFor(() => expect(store.hasProject(FILM)).toBe(true));
  go(href);
  render(
    <StoreProvider store={store}>
      <App />
    </StoreProvider>,
  );
}

const jobs = (type: string): Extract<Entity, { kind: "job" }>[] => [...studio.entities.values()].filter((one) => one.kind === "job").filter(({ data }) => data.type === type);
const line = (id: string, text: string, kept = false) => ({ id, speaker: "Man", text, kept });
const pitch = (vendor: string, title: string, lines: DataOf<"pitch">["lines"], more: Partial<DataOf<"pitch">> = {}): DataOf<"pitch"> => ({
  round: 1, writer: { vendor, model: "m" }, title, premise: `${title} happens.`, lines, why: "It is true.", status: "ready", ...more,
});

describe("three writers", () => {
  it("start on an idea when he presses Return, and have their places before they answer", async () => {
    await open("/");
    const box = await screen.findByRole("textbox", { name: "A new idea" });
    await userEvent.type(box, "A chair nobody may sit in.{Enter}");
    const made = store.list("project").find(({ data }) => data.idea === "A chair nobody may sit in.");
    expect(location.pathname).toBe(`/p/${made?.id}/script`);
    expect(await screen.findAllByText("Waiting for a turn")).toHaveLength(3);
    await waitFor(() => expect(jobs("pitch")).toHaveLength(1));
    expect(jobs("pitch")[0]).toMatchObject({ projectId: made?.id, data: { input: { round: 1, writers: [], run: expect.any(String) } } });
  });

  it("make a script from the pick and every line he kept", async () => {
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where is it?"), line("l2", "It’s going round.")])], ["pitch", "x2", pitch("openai", "Rain", [line("l3", "Mm.")])]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    await userEvent.click(await screen.findByRole("button", { name: /going round/ }));
    await userEvent.click(screen.getByRole("button", { name: /Mm\./ }));
    const kept = screen.getByRole("complementary", { name: "Lines you kept" });
    expect(within(kept).getByText("It’s going round.")).toBeDefined();
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    await waitFor(() => expect(within(kept).queryByText("Mm.")).toBeNull());
    await userEvent.click(within(kept).getByRole("button", { name: /^Write “Bus” with this line/ }));
    await waitFor(() => expect(jobs("write")[0]?.data.input).toEqual({ pitchId: "x1", keptLineIds: ["l2"], run: expect.any(String) }));
    expect(here()).toMatchObject({ at: {} });
    expect(await screen.findByText(/Writing a new script/)).toBeDefined();
  });

  it("are read, kept from and picked without a mouse", async () => {
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where is it?"), line("l2", "Going round.")])], ["pitch", "x2", pitch("openai", "Rain", [line("l3", "Mm."), line("l4", "Wet.")])]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    await screen.findByRole("button", { name: /Wet/ });
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement?.textContent).toContain("Going round.");
    await userEvent.keyboard("{ArrowRight}");
    expect(document.activeElement?.textContent).toContain("Wet.");
    await userEvent.keyboard("{Enter}");
    await waitFor(() => expect(store.get("pitch", "x2")?.data.lines.map(({ kept }) => kept)).toEqual([false, true]));
    await userEvent.keyboard("w");
    await waitFor(() => expect(jobs("write")[0]?.data.input).toEqual({ pitchId: "x2", keptLineIds: ["l4"], run: expect.any(String) }));
  });

  it("stay out of the way while the script is written, even before the studio’s event about it", async () => {
    await studio.write({ label: "Empty", ops: ["b1", "s1"].map((id) => ({ op: "delete", id, baseRev: 1 })) });
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where is it?")])]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    const write = await screen.findByRole("button", { name: "Write it" });
    studio.isSlow = true;
    await userEvent.click(write);
    await waitFor(() => expect(jobs("write")).toHaveLength(1));
    await waitFor(() => expect(Object.keys(localStorage).filter((key) => key.startsWith("alm.asked."))).toHaveLength(0));
    expect(here()).toMatchObject({ at: {} });
    expect(here()).not.toMatchObject({ at: { view: "pitches" } });
    expect(screen.getByText(/Turning the pitch into scenes/)).toBeDefined();
  });

  it("keep a line he liked before its writer was done, without touching the writer’s card", async () => {
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where is it?")], { status: "writing" })]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    const button = await screen.findByRole("button", { name: /Where is it/ });
    await userEvent.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(store.get("pitch", "x1")?.data.lines[0]?.kept).toBe(false);
    await patch("x1", { lines: [line("l1", "Where is it?"), line("l2", "Gone.")], status: "ready" });
    await waitFor(() => expect(store.get("pitch", "x1")?.data.lines.map(({ kept }) => kept)).toEqual([true, false]));
  });

  it("keep it even when the writer starts over with other words", async () => {
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where is it?")], { status: "writing" })]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    await userEvent.click(await screen.findByRole("button", { name: /Where is it/ }));
    // He is somewhere else by the time it is done.
    act(() => go("/projects"));
    await patch("x1", { lines: [line("l1", "Something else.")], status: "ready" });
    await waitFor(() => expect(store.get("pitch", "x1")?.data.lines.map(({ text, kept }) => [text, kept])).toEqual([["Something else.", false], ["Where is it?", true]]));
  });

  it("start another round with R, pass on what he kept nothing from, and keep it findable", async () => {
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where?", true)])], ["pitch", "x2", pitch("openai", "Rain", [line("l3", "Mm.")])]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    await screen.findByRole("button", { name: /Another round/ });
    await userEvent.keyboard("r");
    await waitFor(() => expect(jobs("pitch")[0]?.data.input).toEqual({ round: 2, writers: [], ideaMark: expect.any(String) }));
    expect(studio.entities.get("x2")).toMatchObject({ data: { status: "passed" } });
    expect(studio.entities.get("x1")).toMatchObject({ data: { status: "ready" } });
    const earlier = screen.getByRole("region", { name: "Earlier rounds" });
    expect(within(earlier).getByText("Rain")).toBeDefined();
  });

  it("leave the blank page open to him when a script could not be written", async () => {
    await studio.write({ label: "Empty", ops: ["b1", "s1"].map((id) => ({ op: "delete", id, baseRev: 1 })) });
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where is it?")])], ["job", "j1", { type: "write", input: { pitchId: "x1", keptLineIds: [] }, status: "failed", error: "Claude has used up its subscription for now.", attempt: 1 }]]);
    await open(projectHref(FILM, {}, "script"));
    expect(await screen.findByText("Claude has used up its subscription for now.")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Back to the pitches" }));
    await userEvent.click(await screen.findByRole("button", { name: "Write it myself" }));
    expect(await screen.findByRole("textbox", { name: "First line" })).toBeDefined();
    await userEvent.keyboard("Hello.");
    const wall = screen.getByRole("link", { name: "Rough Cut" }).getAttribute("href") ?? "";
    act(() => go(wall));
    expect(await screen.findByRole("button", { name: "New scene" })).toBeDefined();
  });

  it("step aside when the idea is a script already", async () => {
    await studio.write({ label: "Empty", ops: ["b1", "s1"].map((id) => ({ op: "delete", id, baseRev: 1 })) });
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where is it?")])]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    await screen.findByRole("button", { name: /Another round/ });
    expect(screen.queryByRole("button", { name: /^Use it as the script/ })).toBeNull();
    await patch(FILM, { idea: "A talk show.\n\nHost: How does it work?\nBruno: You press it.\nPercy: Then you talk." });
    await userEvent.click(await screen.findByRole("button", { name: /^Use it as the script/ }));
    await waitFor(() => expect(jobs("write")[0]?.data.input).toEqual({ from: "idea", run: expect.any(String) }));
    expect(screen.getByText("Breaking it into scenes")).toBeDefined();
    expect(jobs("pitch")).toHaveLength(0);
  });

  it("save a line he keeps on the pitch he already picked", async () => {
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [line("l1", "Where is it?")], { status: "picked" })]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    await userEvent.click(await screen.findByRole("button", { name: /Where is it/ }));
    expect(store.get("pitch", "x1")?.data.lines[0]?.kept).toBe(true);
  });

  it("say plainly why one of them can’t write", async () => {
    await agent([["pitch", "x1", pitch("openai", "", [], { status: "failed", why: "Codex has used up its subscription for now." })]]);
    await open(projectHref(FILM, { view: "pitches" }, "script"));
    expect(await screen.findByText("Codex has used up its subscription for now.")).toBeDefined();
  });
});

describe("the crew", () => {
  it("brings back words he cleared before it undoes anything in the film", async () => {
    await open(projectHref(FILM, {}, "script"));
    act(() => void store.change("Rename it", (tx) => tx.patch("project", FILM, { title: "Found" })));
    await userEvent.click(await screen.findByRole("button", { name: "The crew" }));
    const field = await within(screen.getByRole("complementary", { name: "The crew" })).findByRole<HTMLTextAreaElement>("textbox", { name: "Ask the crew" });
    await userEvent.type(field, "Cut the end");
    await userEvent.clear(field);
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    expect(field.value).toBe("Cut the end");
    expect(store.get("project", FILM)?.data.title).toBe("Found");
  });

  const finish = async (id: string, result: object) => patch(id, { status: "succeeded", result });

  it("gets a sentence from Cmd+K with what is on screen, answers, and one Cmd+Z takes all of it back", async () => {
    await open(projectHref(FILM, { scene: "s1", beat: "b1" }, "script"));
    await screen.findByRole("textbox", { name: "Line" });
    await userEvent.keyboard(`{${MOD}>}k{/${MOD}}`);
    await userEvent.type(await screen.findByRole("combobox"), "make him sorry about it{Enter}");
    await waitFor(() => expect(jobs("crew")).toHaveLength(1));
    const [job] = jobs("crew");
    expect(job?.data.input).toEqual({ prompt: "make him sorry about it", context: expect.objectContaining({ room: "script", sceneId: "s1", beatId: "b1" }) });
    const panel = await screen.findByRole("complementary", { name: "The crew" });

    const first = await patch("b1", { line: "Sorry." });
    const second = await patch("s1", { title: "Sorry kitchen" });
    await finish(job?.id ?? "", { reply: "He’s sorry now.", changeIds: [first, second], places: [{ label: "Made him sorry", sceneId: "s1" }] });
    expect(await within(panel).findByText("He’s sorry now.")).toBeDefined();
    expect(within(panel).getByRole("link", { name: /Made him sorry/ }).getAttribute("href")).toContain("scene=s1");
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    expect(store.get("scene", "s1")?.data.title).toBe("Kitchen");
    expect(store.get("beat", "b1")?.data.line).toBe("I didn’t lose it.");
    expect(within(panel).getByText("Taken back")).toBeDefined();
    await userEvent.keyboard(`{${MOD}>}{Shift>}z{/Shift}{/${MOD}}`);
    expect(store.get("scene", "s1")?.data.title).toBe("Sorry kitchen");
    expect(store.get("beat", "b1")?.data.line).toBe("Sorry.");
    expect(within(panel).queryByText("Taken back")).toBeNull();
    // Brought back, it is still one answer, and the same key takes all of it again.
    await userEvent.keyboard(`{${MOD}>}z{/${MOD}}`);
    expect(store.get("scene", "s1")?.data.title).toBe("Kitchen");
    expect(store.get("beat", "b1")?.data.line).toBe("I didn’t lose it.");
  });

  it("goes ahead once the picture it waited for is called off", async () => {
    await open("/");
    const answer = studio.fetch;
    studio.fetch = (path, init) => (path === "/api/uploads" ? new Promise(() => undefined) : answer(path, init));
    act(() => void store.uploads.attach(FILM, new NodeFile(["x"], "park.png", { type: "image/png" }) as unknown as File, false));
    await waitFor(() => expect(store.uploads.waitingFor(FILM)).toHaveLength(1));
    askCrew(store, FILM, "look at this");
    await new Promise((done) => setTimeout(done, 30));
    expect(jobs("crew")).toHaveLength(0);
    act(() => store.uploads.cancel(store.uploads.waitingFor(FILM)[0]?.id ?? ""));
    await waitFor(() => expect(jobs("crew")).toHaveLength(1));
  });

  it("keeps a request made offline until the studio is back", async () => {
    let isAway = false;
    const kept = () => Object.keys(localStorage).filter((key) => key.startsWith("alm.asked."));
    const real = studio.fetch;
    studio.fetch = (path, init) => (isAway && path.startsWith("/api/jobs") ? Promise.reject(new Error("offline")) : real(path, init));
    await open(projectHref(FILM, {}, "script"));
    await userEvent.click(await screen.findByRole("button", { name: "The crew" }));
    isAway = true;
    const panel = screen.getByRole("complementary", { name: "The crew" });
    await userEvent.type(await within(panel).findByRole("textbox", { name: "Ask the crew" }), "cut the end{Enter}");
    expect(within(panel).getByText(/Waiting for the studio/)).toBeDefined();
    expect(kept()).toHaveLength(1);
    isAway = false;
    await waitFor(() => expect(jobs("crew")).toHaveLength(1));
    await waitFor(() => expect(kept()).toHaveLength(0));
  });

  it("leaves Cmd+Z for what he saw, and not for a pitch filling in or a voice", async () => {
    await open(projectHref(FILM, {}, "script"));
    await screen.findByRole("textbox", { name: "Line" });
    await patch("b1", { line: "Sorry." });
    await patch("b1", { voiceAssetId: "v1" });
    await agent([["pitch", "x1", pitch("anthropic", "Bus", [])]]);
    await waitFor(() => expect(store.get("pitch", "x1")).toBeDefined());
    await agent([["note", "n1", { body: "Is this too long?", state: "draft", target: { beatId: "b1" }, source: "agent" }]], "Left a note");
    await waitFor(() => expect(store.get("note", "n1")).toBeDefined());
    expect(store.undo()?.label).toBe("Left a note");
    expect(store.get("note", "n1")).toBeUndefined();
    expect(store.undo()?.label).toBe("Changed it");
    expect(store.get("beat", "b1")?.data.line).toBe("I didn’t lose it.");
  });
});
