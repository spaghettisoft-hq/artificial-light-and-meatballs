import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Author, type DataOf, type Kind, newId } from "../../protocol";
import { go } from "../../shell/router";
import { type Store, StoreProvider } from "../../store";
import { openFilm, PROJECT } from "../../test/film";
import type { FakeStudio } from "../../test/studio";
import WriteRoom from "../WriteRoom";
import { LANDING } from "./ink";
import { type Hold, holdIn, timeIn } from "./model";
import { landedIn } from "./version";
import { useHolding } from "./use-holding";
import { scenesOf } from "../../story/read";

const WORKER: Author = { type: "agent", name: "Writers" };
let store: Store;
let studio: FakeStudio;

async function create<K extends Kind>(kind: K, id: string, data: DataOf<K>): Promise<void> {
  await act(async () => void (await studio.write({ label: "Work", ops: [{ op: "create", kind, id, projectId: PROJECT, data }] }, WORKER)));
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const patch = (id: string, fields: Record<string, unknown>) => act(async () => void (await studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: fields }] }, WORKER)));
const line = (id: string, text: string, speaker = "Nonna") => ({ id, speaker, text, kept: false });
const pitch = (vendor: string, more: Partial<DataOf<"pitch">> = {}): DataOf<"pitch"> => ({ round: 1, writer: { vendor, model: "m" }, title: "", premise: "", lines: [], why: "", status: "writing", ...more });
const job = (type: string, input: Record<string, unknown>, more: Partial<DataOf<"job">> = {}): DataOf<"job"> => ({ type, input: { run: "run-1", round: 1, ...input }, status: "running", attempt: 1, ...more });
const show = () => render(<StoreProvider store={store}><WriteRoom projectId={PROJECT} /></StoreProvider>);
const hold = () => document.querySelector(".hold");

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  localStorage.clear();
  go(`/p/${PROJECT}/script`);
  ({ store, studio } = await openFilm([], { idea: "Soup.\nNonna: Who puts a kettle on for soup?" }));
});
afterEach(() => {
  cleanup();
  store.close();
  vi.restoreAllMocks();
});

describe("what it shows", () => {
  it("follows the studio from the first word to the one version, and knows nothing more", async () => {
    const asked = newId();
    await create("job", asked, job("pitch", {}, { status: "queued" }));
    expect(holdIn(store, PROJECT)).toMatchObject({ state: "going", seats: [{ state: "waiting" }, { state: "waiting" }, { state: "waiting" }] });
    await patch(asked, { status: "running" });
    await create("pitch", "take-1", pitch("anthropic"));
    await create("pitch", "take-2", pitch("openai", { lines: [line("a", "Hm.")] }));
    await create("pitch", "take-3", pitch("google", { status: "failed", why: "Gemini isn’t signed in." }));
    expect(holdIn(store, PROJECT)?.seats.map(({ state, why }) => [state, why])).toEqual([["reading", undefined], ["writing", undefined], ["failed", "Gemini isn’t signed in."]]);
    expect(holdIn(store, PROJECT)?.seats[1]?.since).toBe(timeIn(asked));
    await patch("take-2", { status: "ready" });
    await patch("take-1", { status: "ready", lines: [line("b", "Two spoons.")] });
    await create("job", newId(), job("write", { from: "drafts" }, { progress: { message: "Going over it once more" } }));
    const now = holdIn(store, PROJECT);
    // Who leads today's council is only known at the end.
    expect(now?.editor).toMatchObject({ words: "Going over it once more" });
    expect(now?.seats.map(({ state }) => state)).toEqual(["done", "done", "failed"]);
  });

  it("still has everybody's place when he stops it before anybody began", async () => {
    await create("job", "j1", job("pitch", {}, { status: "cancelled" }));
    expect(holdIn(store, PROJECT)).toMatchObject({ state: "stopped", seats: [{ vendor: "anthropic" }, { vendor: "openai" }, { vendor: "google" }] });
  });

  it("isn't there for his own script, a pitch he picked, or once there are drawings", async () => {
    await create("job", "j1", job("write", { from: "idea" }));
    expect(holdIn(store, PROJECT)).toBeUndefined();
    await create("job", "j2", job("write", { from: undefined, pitchId: "p", run: "run-2" }));
    expect(holdIn(store, PROJECT)).toBeUndefined();
    await create("job", "j3", job("pitch", { run: "run-3" }, { status: "succeeded" }));
    await create("job", "j4", job("draw", { run: "run-3" }));
    expect(holdIn(store, PROJECT)).toBeUndefined();
  });

  it("keeps what they wrote after he stopped it, and goes on with one press", async () => {
    const asked = newId();
    await create("job", asked, job("pitch", {}));
    await create("pitch", "take-1", pitch("anthropic", { lines: [line("a", "Two spoons.")] }));
    let answer = (): void => undefined;
    vi.spyOn(store.api, "stopRun").mockImplementation(async () => {
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      // As the studio does it.
      await studio.write({ label: "Stop", ops: [{ op: "patch", id: "take-1", baseRev: 1, patch: { status: "failed", why: "Stopped before it was done." } }, { op: "patch", id: asked, baseRev: 1, patch: { status: "cancelled" } }] }, WORKER);
      return [];
    });
    show();
    await waitFor(() => expect(document.querySelector(".hold-says")?.textContent).toContain("Two spoons."));
    await userEvent.click(screen.getByRole("button", { name: "Stop" }));
    // The studio takes its time, and he sees that it heard him.
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Stopping" }).disabled).toBe(true);
    answer();
    await screen.findByText("Stopped. What they wrote is still here.");
    expect(document.querySelector(".hold-far")?.textContent).toBe("Stopped, 1 line");
    expect(document.querySelector(".hold-says")?.textContent).toContain("Two spoons.");
    await userEvent.click(screen.getByRole("button", { name: "Go on" }));
    await screen.findAllByText("Waiting for a turn");
  });

  it("shows how long the editor is at what it does, also while the last writer still writes", async () => {
    // The studio makes both ids when he presses, so they say nothing about when the editor began.
    const run = [newId(Date.now() - 600_000), newId(Date.now() - 600_000)] as const;
    await create("job", run[0], job("pitch", {}));
    await create("pitch", "take-1", pitch("anthropic", { status: "ready", lines: [line("a", "Two spoons.")] }));
    await create("job", run[1], job("write", { from: "drafts" }));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 65_000);
    show();
    await waitFor(() => expect(document.querySelector(".hold-editor time")?.textContent).toMatch(/^1:0\d$/));
    await patch(run[1], { status: "cancelled" });
    await waitFor(() => expect(document.querySelector(".hold-editor time")).toBeNull());
  });

  it("shows the script part by part, who makes it, and whose words the last ones are", async () => {
    const [asked, writing] = [newId(), newId()];
    await create("job", asked, job("pitch", {}, { status: "succeeded" }));
    await create("pitch", "take-1", pitch("openai", { status: "ready", lines: [line("a", "Two spoons in one soup.")] }));
    await create("job", writing, job("write", { from: "drafts" }, { progress: { message: "Making one script from the drafts" } }));
    // One that he stopped before is in the same round.
    await create("pitch", newId(1_000), pitch("google", { madeFrom: [], status: "failed", outline: ["Old"], parts: [{ id: "old", name: "Old", what: "", rows: [] }] }));
    show();
    await screen.findByText("Making one script from the drafts");
    const script = `${writing.slice(0, 13)}-7abc-8abc-0123456789ab`;
    await create("pitch", script, pitch("anthropic", { madeFrom: [], parts: [] }));
    expect((await screen.findByRole("heading", { name: "The editor" })).nextElementSibling?.textContent).toMatch(/^Claude, reading the take/);
    const parts = [{ id: "p1", name: "The kettle", what: "", rows: [] }];
    await patch(script, { outline: ["The kettle", "Two spoons"], parts, lines: [{ ...line("s1", "Two spoons in one soup."), part: "p1", from: "take-1" }] });
    await screen.findByText("Claude, part 2 of 2");
    expect(document.querySelector(".hold-picked")?.textContent).toBe("The kettle, from GPTTwo spoons in one soup.");
    // Somebody else takes over, and it starts again.
    await patch(script, { writer: { vendor: "google", model: "m" }, outline: [], parts: [], lines: [] });
    await screen.findByText("Gemini, reading the take");
    expect(document.querySelector(".hold-picked")).toBeNull();
    await patch(script, { status: "ready", outline: ["The kettle"], parts, lines: [{ ...line("s1", "A new one."), part: "p1", from: "editor" }] });
    await screen.findByText("Cutting it into scenes");
    // The last line says nothing any more. What is decided now is where a scene ends.
    expect(document.querySelector(".hold-picked")).toBeNull();
    await patch(script, { scenes: [{ title: "Steam", camera: "Close on the lid.", lines: ["s1"] }] });
    await screen.findByText("1 scene");
    expect(document.querySelector(".hold-scene")?.textContent).toBe("1SteamClose on the lid.");
    await patch(script, { scenes: [{ title: "Steam", camera: "Close on the lid.", lines: ["s1"], again: true }] });
    await screen.findByText("Going over the scenes once more");
  });

  it("says who is new while they are being sketched, and nobody else", async () => {
    const character = (name: string, stage: "mockup" | "approved"): DataOf<"character"> => ({ name, stage, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" });
    for (const [id, name, stage] of [["c1", "Dana", "mockup"], ["c2", "Nonna", "mockup"], ["c3", "Gail", "approved"]] as const) await create("character", id, character(name, stage));
    await create("job", "j1", job("pitch", {}, { status: "succeeded" }));
    await create("job", "j2", job("write", { from: "drafts" }));
    await create("job", "m1", job("mockup", { characterId: "c1" }));
    await create("job", "m2", job("mockup", { characterId: "c2" }, { status: "queued" }));
    await create("job", "m3", job("mockup", { characterId: "c3" }));
    show();
    const foot = () => document.querySelector(".hold-foot span")?.textContent;
    await waitFor(() => expect(foot()).toBe("Dana is new and being sketched now."));
    await patch("m2", { status: "running" });
    await waitFor(() => expect(foot()).toBe("Dana and Nonna are new and being sketched now."));
    for (const id of ["m1", "m2"]) await patch(id, { status: "succeeded" });
    await waitFor(() => expect(foot()).toBe("You can leave. It goes on by itself."));
  });

  it("tells a screen reader what changed, and not every line", async () => {
    await create("job", "j1", job("pitch", {}));
    await create("pitch", "take-1", pitch("anthropic", { lines: [line("a", "Two")] }));
    show();
    const news = () => within(hold() as HTMLElement).getByRole("status").textContent;
    expect(news()).toBe("");
    await patch("take-1", { lines: [line("a", "Two spoons.")] });
    expect(news()).toBe("");
    await patch("take-1", { status: "ready" });
    await waitFor(() => expect(news()).toBe("Claude: Done."));
  });
});

describe("a whole take", () => {
  it("opens from a name, grows while he reads, and goes back with Escape or a press beside it", async () => {
    await create("job", "j1", job("pitch", {}));
    await create("pitch", "take-1", pitch("anthropic", { title: "Soup", lines: [line("a", "Two spoons.")] }));
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Read all of what Claude wrote" }));
    const page = await screen.findByRole("dialog", { name: "What Claude wrote" });
    await patch("take-1", { lines: [line("a", "Two spoons."), line("b", "One knock.")] });
    expect(await within(page).findByText("One knock.")).toBeTruthy();
    fireEvent(page, new Event("close"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "What Claude wrote" })).toBeNull());
    expect(hold()).not.toBeNull();
  });
});

describe("from there to the script", () => {
  const SCENES = [["s1", "The kettle", "Who puts a kettle on for soup?"], ["s2", "Two spoons", "There are two spoons in here."], ["s3", "New", "Nobody wrote this one before."]] as const;
  const land = () => act(async () => {
    await studio.write({ label: "Wrote one script", ops: SCENES.flatMap(([id, title, text], index) => [
      { op: "create" as const, kind: "scene", id, projectId: PROJECT, data: { order: `a${index}`, title, status: "open", action: "", sound: "" } },
      { op: "create" as const, kind: "beat", id: `beat-${id}`, projectId: PROJECT, data: { sceneId: id, order: "a0", line: text, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } },
    ]) }, WORKER);
  });
  const write = async () => {
    await create("job", "j1", job("pitch", {}, { status: "succeeded" }));
    await create("pitch", "take-1", pitch("anthropic", { status: "ready", lines: [line("a", "Who puts a kettle on for soup?"), line("b", "There are two spoons in here.")] }));
    await create("job", "j2", job("write", { from: "drafts" }));
  };
  const page = () => document.querySelector(".write-page");

  it("sends every row to the scene that has it, from where it was written", async () => {
    await write();
    const before = holdIn(store, PROJECT) as Hold;
    await land();
    await waitFor(() => expect(scenesOf(store, PROJECT)).toHaveLength(3));
    const rows = landedIn(store, scenesOf(store, PROJECT), before, store.get("project", PROJECT)?.data.idea ?? "").filter(({ kind }) => kind === "line");
    expect(rows.map(({ group, from }) => [group, typeof from === "object" ? from.seat : from])).toEqual([[0, "idea"], [1, "take-1"], [2, undefined]]);
  });

  it("goes on from where each row of the script stands, also when a part became two scenes", async () => {
    await write();
    const said = ["Who puts a kettle on for soup?", "There are two spoons in here."].map((text, index) => ({ id: `l${index}`, text, part: "p1", from: index ? "take-1" : "owner" }));
    const before: Hold = { ...(holdIn(store, PROJECT) as Hold), editor: { words: "", version: { isDone: true, scenes: [], parts: [{ id: "p1", name: "Soup" }], lines: said } } };
    await land();
    for (const [index, id] of ["beat-s1", "beat-s2"].entries()) await patch(id, { from: { pitchId: "script", lineId: `l${index}` } });
    await waitFor(() => expect(store.get("beat", "beat-s2")?.data.from).toBeTruthy());
    const rows = landedIn(store, scenesOf(store, PROJECT), before, "");
    expect(rows.map(({ key, group, from }) => [key, group, typeof from === "object" ? from.seat : from])).toEqual([["p1", 0, undefined], ["l0/0", 0, "idea"], ["s2", 1, undefined], ["l1/0", 1, "take-1"], ["s3", 2, undefined], ["beat-s3/0", 2, undefined]]);
  });

  it("covers the script while the scenes land, and then there is only the script, which he goes on with", async () => {
    await write();
    show();
    await screen.findByText("Making one from all of them");
    await land();
    await waitFor(() => expect(page()?.getAttribute("data-landing")).toBe("covered"));
    // The page is there and at work already.
    expect(document.querySelectorAll(".write-page [data-scene]")).toHaveLength(3);
    await waitFor(() => expect(page()?.getAttribute("data-landing")).toBe("shown"));
    await waitFor(() => expect(hold()).toBeNull());
    expect(page()?.hasAttribute("data-landing")).toBe(false);
  });

  it.each([["a key", () => fireEvent.keyDown(window, { key: "ArrowDown" })], ["a press", () => fireEvent.pointerDown(document.body)], ["another size", () => fireEvent(window, new Event("resize"))]])("ends with %s", async (_, act_) => {
    await write();
    show();
    await screen.findByText("Making one from all of them");
    await land();
    await waitFor(() => expect(page()?.getAttribute("data-landing")).toBe("covered"));
    act_();
    expect(hold()).toBeNull();
    expect(page()?.hasAttribute("data-landing")).toBe(false);
  });

  it("has the script at once when he comes back after it was done", async () => {
    await write();
    await land();
    show();
    await waitFor(() => expect(document.querySelectorAll(".write-page [data-scene]")).toHaveLength(3));
    expect(hold()).toBeNull();
    expect(page()?.hasAttribute("data-landing")).toBe(false);
  });

  const going: Hold = { run: "r", state: "going", seats: [] };
  const landing = (isHere = true) => {
    const hook = renderHook(({ now, has }: { now: Hold | undefined; has: boolean }) => useHolding(now, has, isHere), { initialProps: { now: going as Hold | undefined, has: false } });
    expect(hook.result.current).toMatchObject({ hold: going, landing: undefined });
    hook.rerender({ now: undefined, has: true });
    return hook;
  };

  it("is for whoever looks at the page, and moves only for somebody who likes that", () => {
    expect(landing().result.current).toMatchObject({ hold: going, landing: "covered" });
    expect(landing(false).result.current).toMatchObject({ hold: undefined, landing: undefined });
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const away = landing();
    expect(away.result.current.landing).toBeUndefined();
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    away.rerender({ now: undefined, has: true });
    expect(away.result.current.landing).toBeUndefined();
    vi.spyOn(window, "matchMedia").mockImplementation((media) => Object.assign(new EventTarget(), { matches: media.includes("reduce"), media, onchange: null, addListener: () => undefined, removeListener: () => undefined }));
    expect(landing().result.current.landing).toBeUndefined();
  });

  it("happens once", () => {
    const hook = landing();
    act(() => hook.result.current.onShow());
    expect(hook.result.current.landing).toBe("shown");
    act(() => hook.result.current.onEnd());
    expect(hook.result.current).toMatchObject({ hold: undefined, landing: undefined });
    hook.rerender({ now: undefined, has: true });
    expect(hook.result.current.landing).toBeUndefined();
  });

  it("lets the rows go before the words come, so nothing looks crossed out", () => {
    expect(LANDING.lands + 50).toBeLessThanOrEqual(LANDING.shows + 100);
    expect(LANDING.ends).toBeLessThan(5_000);
  });
});

it("keeps the marks of other companies on this screen", () => {
  const root = join(process.cwd(), "..");
  const files = ["web/src", "worker/src"].flatMap((folder) => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).map((path) => join(folder, path).replaceAll("\\", "/")));
  const users = files.filter((path) => /\.tsx?$/.test(path) && /hold\/marks|\.\/marks"/.test(readFileSync(join(root, path), "utf8")));
  expect(users.filter((path) => !path.startsWith("web/src/script/hold/"))).toEqual([]);
});
