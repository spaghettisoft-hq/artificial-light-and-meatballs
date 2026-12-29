import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "../protocol";
import type { ToolEntry } from "../protocol/tools";
import { App } from "../shell/App";
import { listenForKeys } from "../shell/commands";
import { go, here } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { keepWords } from "../idea/said";
import { deleteScenes } from "../story/scenes";
import { settled } from "../test/film";
import { begin, factsOf, STARTER } from "./flow";
import { addSampleScenes, idsOf, startFilm } from "./starter";

const PICTURE = readFileSync(join(process.cwd(), "src/onboarding/frames/call.webp"));
const LAUNCH = readFileSync(join(process.cwd(), "src/onboarding/frames/launch.webp"));
const KNOCK = readFileSync(join(process.cwd(), "src/onboarding/frames/knock.webp"));
const UNDO = /Mac/.test(navigator.userAgent) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}";
const WELCOME_HEADING = "Make the film before you pay for a clip.";

let studio: FakeStudio;
let store: Store;
let database: string;
let stopKeys: () => void;

const show = () => render(<StoreProvider store={store}><App /></StoreProvider>);
async function open(): Promise<void> {
  store = await Store.open({ database, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
}
/** The page is gone from one moment to the next, and somebody opens the app again. */
async function reload(): Promise<void> {
  cleanup();
  store.close();
  await open();
  show();
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  // The app's own files. Everything else goes through the studio.
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("call.webp")) return new Response(PICTURE, { headers: { "Content-Type": "image/webp" } });
    if (path.endsWith("launch.webp")) return new Response(LAUNCH, { headers: { "Content-Type": "image/webp" } });
    if (path.endsWith("knock.webp")) return new Response(KNOCK, { headers: { "Content-Type": "image/webp" } });
    throw new TypeError(`Nothing may be asked of ${path}`);
  }));
  studio = new FakeStudio();
  studio.settings.settings.onboarding = null;
  database = `welcome-${newId()}`;
  go("/");
  stopKeys = listenForKeys();
  // jsdom loads no pictures.
  HTMLImageElement.prototype.decode ??= () => Promise.resolve();
});
afterEach(() => {
  cleanup();
  stopKeys();
  store.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
/** The one that Return presses too says so after its name. */
const named = (name: string) => (found: string): boolean => found.replace(/ ?Return$/, "") === name;
const press = (name: string) => userEvent.click(screen.getByRole("button", { name: named(name) }));
const saved = () => studio.settings.settings.onboarding;
const film = () => saved()?.projectId ?? "";
const beat = () => store.get("beat", idsOf(film()).beat)?.data;
const captions = () => document.querySelector(".alm-caption")?.textContent;
const projects = () => [...studio.entities.values()].filter(({ kind, deleted }) => kind === "project" && !deleted);
const jobs = () => studio.requests.filter((each) => each.startsWith("POST /api/jobs"));

/** To the step where the film is changed. */
async function start(): Promise<void> {
  await open();
  show();
  await heading(WELCOME_HEADING);
  await press("Use this one");
  await heading("Move in on it.");
}

/** A press on the picture, at these fractions of it. */
async function aimAt(x: number, y: number): Promise<void> {
  const picture = await screen.findByRole("button", { name: /^The picture\./ });
  picture.getBoundingClientRect = () => ({ left: 100, top: 50, width: 800, height: 450 }) as DOMRect;
  fireEvent.click(picture, { detail: 1, clientX: 100 + x * 800, clientY: 50 + y * 450 });
}

describe("who sees it", () => {
  it("opens by itself in a new studio, with nothing around it", async () => {
    await open();
    show();
    await heading(WELCOME_HEADING);
    expect(here()).toMatchObject({ page: "welcome" });
    expect(document.querySelector(".rail, .crew, .splicey-mark")).toBeNull();
    expect(screen.queryByRole("button", { name: "Call Splicey" })).toBeNull();
    // Looking at it writes nothing down and makes nothing.
    expect([saved(), projects()]).toEqual([null, []]);
  });

  it.each(["skipped", "done", "open"] as const)("stays away once it was %s", async (status) => {
    studio.settings.settings.onboarding = { ...begin(), status };
    await open();
    show();
    await waitFor(() => expect(store.settings.told).not.toBeNull());
    await screen.findByRole("heading", { level: 1, name: "Home" });
    expect(here()).toMatchObject({ page: "home" });
  });

  it("stays away from a studio with a film, also when its last film goes", async () => {
    await studio.write({ label: "Seed", ops: [{ op: "create", kind: "project", id: "p1", projectId: null, data: { type: "commercial", title: "Old", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false } }] });
    await open();
    show();
    await waitFor(() => expect(store.hasProject("p1")).toBe(true));
    act(() => void store.change("Delete", (tx) => tx.delete("p1")));
    await settled(store);
    expect(store.list("project")).toHaveLength(0);
    expect(here()).toMatchObject({ page: "home" });
  });
});

describe("the first film", () => {
  it("writes its id down first, and is one change with everything in it", async () => {
    await start();
    const id = film();
    const { scene, beat: line, change } = idsOf(id);
    await settled(store);
    const order = studio.requests.filter((each) => /^(PATCH|POST)/.test(each));
    expect(order[0]).toBe("PATCH /api/settings");
    expect(order.indexOf("PATCH /api/settings")).toBeLessThan(order.indexOf("POST /api/changes"));
    expect(order.filter((each) => each === "POST /api/changes")).toHaveLength(1);
    const [made] = await new Api(studio.fetch).history(id);
    expect(made).toMatchObject({ changeId: change, label: "Start your first film" });
    expect(studio.entities.get(line)?.data).toMatchObject({ sceneId: scene, line: STARTER.line, advance: { type: "frames", frames: 72 } });
    const { frameAssetId = "" } = store.get("scene", scene)?.data ?? {};
    expect(store.get("asset", frameAssetId)?.data).toMatchObject({ rights: "cleared", mime: "image/webp", bytes: PICTURE.length });
    expect(store.get("project", id)?.data.fps).toBe(24);
    expect(saved()).toEqual({ version: 1, status: "open", at: "change", projectId: id, passed: [] });
  });

  it("is made after a crash between its id and the film, once, and starts nothing else", async () => {
    const plan = begin();
    studio.settings.settings.onboarding = plan;
    go("/welcome");
    await open();
    show();
    await waitFor(() => expect(projects().map(({ id }) => id)).toEqual([plan.projectId]));
    await heading(WELCOME_HEADING);
    // As if the answer got lost: the same again changes nothing.
    await Promise.all([startFilm(store), startFilm(store)]);
    await reload();
    await heading(WELCOME_HEADING);
    await settled(store);
    expect(projects()).toHaveLength(1);
    expect(studio.made.filter((id) => studio.entities.get(id)?.kind === "beat")).toEqual([idsOf(plan.projectId).beat]);
    expect(saved()).toEqual(plan);
    expect(jobs()).toEqual([]);
  });

  it("is a new one after they deleted it, and never by itself", async () => {
    await start();
    const first = film();
    await settled(store);
    act(() => void store.change("Delete", (tx) => tx.delete(first)));
    await settled(store);
    await reload();
    await heading(WELCOME_HEADING);
    await waitFor(() => expect(studio.requests.at(-1)).toBe(`GET /api/entities/${first}/history`));
    expect(projects()).toEqual([]);
    await press("Use this one");
    await heading("Move in on it.");
    expect(film()).not.toBe(first);
    // The page shows the film before the studio has it.
    await settled(store);
    expect(projects().map(({ id }) => id)).toEqual([film()]);
  });

  it("begins with their own picture, and takes no kind that needs FFmpeg", async () => {
    await open();
    show();
    await heading(WELCOME_HEADING);
    const input = screen.getByLabelText<HTMLInputElement>("A picture of yours");
    expect(input.accept).toBe("image/png,image/jpeg,image/webp");
    fireEvent.change(input, { target: { files: [new File(["x"], "clip.heic", { type: "image/heic" })] } });
    expect(await screen.findByText(/Use a PNG, a JPEG or a WebP/)).toBeTruthy();
    expect(projects()).toEqual([]);
    fireEvent.change(input, { target: { files: [new File(["mine"], "mine.png", { type: "image/png" })] } });
    await heading("Move in on it.");
    const firstScene = store.get("scene", idsOf(film()).scene)?.data;
    expect(store.get("asset", firstScene?.frameAssetId)?.data.name).toBe("mine.png");
    expect(firstScene?.title).toBe("");
    expect(firstScene?.action).toBe("");
    expect(store.get("project", film())?.data.title).toBe("My first film");
    // A picture is no edit yet.
    expect(screen.getByRole<HTMLButtonElement>("button", { name: named("Continue") }).disabled).toBe(true);
  });

  const LOST = {
    "deleted its scene": () => void deleteScenes(store, store.list("scene", film()).map(({ id }) => id)),
    "cleared its picture": () => void store.change("Clear", (tx) => tx.patch("scene", idsOf(film()).scene, { frameAssetId: null })),
  };
  describe.each(Object.entries(LOST))("after they %s", (_, lose) => {
    it.each(["Use this one", "Use mine"])("has a picture again with %s", async (way) => {
      await start();
      const id = film();
      act(lose);
      await settled(store);
      await reload();
      await heading(WELCOME_HEADING);
      const seen: unknown[] = [];
      const stop = store.subscribe(() => seen.push(store.get("asset", store.list("scene", id)[0]?.data.frameAssetId)?.data.name));
      if (way === "Use mine") fireEvent.change(screen.getByLabelText("A picture of yours"), { target: { files: [new File(["mine"], "mine.png", { type: "image/png" })] } });
      else await press(way);
      await heading("Move in on it.");
      stop();
      await settled(store);
      expect(film()).toBe(id);
      expect(projects()).toHaveLength(1);
      const scenes = store.list("scene", id);
      expect(scenes).toHaveLength(1);
      expect(store.list("beat", id).map(({ data }) => data)).toMatchObject([{ sceneId: scenes[0]?.id, line: STARTER.line, advance: { type: "frames", frames: 72 } }]);
      const name = way === "Use mine" ? "mine.png" : "The call.webp";
      expect(store.get("asset", scenes[0]?.data.frameAssetId)?.data).toMatchObject({ name });
      expect(studio.entities.get(scenes[0]?.id ?? "")?.data).toEqual(scenes[0]?.data);
      // Theirs goes in by itself, and not over the starter.
      expect(new Set(seen.filter(Boolean))).toEqual(new Set([name]));
    });
  });

  it("leaves an approved scene as it is when its film needs a picture", async () => {
    await start();
    const { scene } = idsOf(film());
    act(() => void store.change("Approve", (tx) => tx.patch("scene", scene, { frameAssetId: null, status: "approved" })));
    await settled(store);
    const before = studio.entities.get(scene);
    await heading(WELCOME_HEADING);
    await press("Use this one");
    await waitFor(() => expect(factsOf(store, film())).toMatchObject({ hasPicture: true, scenes: 2 }));
    await settled(store);
    expect(studio.entities.get(scene)).toEqual(before);
  });

  it("says so when the studio is away, and makes no film", async () => {
    await open();
    show();
    await heading(WELCOME_HEADING);
    studio.isDown = true;
    await press("Use this one");
    expect(await screen.findByText(/can’t be reached/)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(WELCOME_HEADING);
    expect(store.list("project")).toEqual([]);
  });
});

describe("the change with no model", () => {
  it("moves in on what they click, says other words and holds longer, and each goes back with one undo", async () => {
    await start();
    await settled(store);
    const asked = studio.requests.length;
    // Nothing answers from here on. Every edit still shows at once.
    studio.isDown = true;
    await waitFor(() => expect(captions()).toBe(STARTER.line));
    const on = () => screen.getByRole<HTMLButtonElement>("button", { name: named("Continue") });
    expect(on().disabled).toBe(true);

    await aimAt(0.7, 0.45);
    expect(beat()?.move).toEqual({ from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.475, y: 0.225, w: 0.45, h: 0.45 } });
    expect(on().disabled).toBe(false);
    expect(document.querySelector<HTMLElement>(".projectionist")?.dataset.state).toBe("projecting");

    // It stays on the picture in a corner.
    await userEvent.keyboard(UNDO);
    expect(beat()?.move).toBeUndefined();
    expect(on().disabled).toBe(true);
    await aimAt(0.02, 0.98);
    expect(beat()?.move?.to).toEqual({ x: 0, y: 0.55, w: 0.45, h: 0.45 });

    const line = screen.getByRole("textbox", { name: "Line" });
    await userEvent.type(line, " Meow.");
    await waitFor(() => expect(captions()).toBe(`${STARTER.line} Meow.`));
    act(() => line.blur());

    await press("Hold it longer");
    expect(beat()?.advance).toEqual({ type: "frames", frames: 96 });
    await press("Hold it longer");
    expect(beat()?.advance).toEqual({ type: "frames", frames: 120 });
    // The control that was pressed keeps the focus, and Cmd+Z works from there too.
    await userEvent.keyboard(UNDO);
    expect(beat()?.advance).toEqual({ type: "frames", frames: 96 });
    await userEvent.keyboard(UNDO);
    expect(beat()).toMatchObject({ advance: { frames: 72 }, line: `${STARTER.line} Meow.` });
    await userEvent.keyboard(UNDO);
    expect(beat()?.line).toBe(STARTER.line);
    await waitFor(() => expect(captions()).toBe(STARTER.line));
    expect(beat()?.move).toBeDefined();
    await userEvent.keyboard(UNDO);
    expect(beat()?.move).toBeUndefined();
    // The film itself isn't an edit of theirs, so it stays.
    await userEvent.keyboard(UNDO);
    expect(store.get("project", film())).toBeDefined();
    expect(on().disabled).toBe(true);

    // No model, no worker and no download had a part in it.
    expect(studio.requests.slice(0, asked).filter((each) => /jobs|tools\/install/.test(each))).toEqual([]);
    expect(jobs()).toEqual([]);
  });

  it("aims from what is on the screen when the camera is in already", async () => {
    await start();
    act(() => void store.change("Close", (tx) => tx.patch("beat", idsOf(film()).beat, { move: { from: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 }, to: { x: 0.5, y: 0.5, w: 0.5, h: 0.5 } } })));
    await aimAt(0, 0);
    // The corner on the screen is the middle of the picture.
    expect(beat()?.move?.to).toEqual({ x: 0.275, y: 0.275, w: 0.45, h: 0.45 });
  });

  it("aims at the middle from the keyboard", async () => {
    await start();
    (await screen.findByRole("button", { name: /^The picture\./ })).focus();
    await userEvent.keyboard("{Enter}");
    expect(beat()?.move?.to).toEqual({ x: 0.275, y: 0.275, w: 0.45, h: 0.45 });
  });
});

describe("the way through", () => {
  it("goes past the steps that need an account to a finished setup, with the film on Home", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await userEvent.keyboard("{Enter}");
    await heading("Grow it to three scenes.");
    await press("I’ll write them");
    await heading("This is your rough cut.");
    await press("This is the shot");
    await heading("Shoot the final take.");
    await press("Skip for now");
    await screen.findByRole("heading", { level: 1, name: "Home" });
    await waitFor(() => expect(saved()).toMatchObject({ status: "done", passed: ["writer", "shoot"] }));
    await waitFor(() => expect(document.querySelector(".home .cover h3 a")?.textContent).toBe(STARTER.title));
    expect(jobs()).toEqual([]);
  });

  it("loads the rest of Are You Eating? locally with no LLM and keeps scene 1 untouched", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("Use sample scenes");
    await heading("This is your rough cut.");
    await settled(store);
    const lines = screen.getAllByRole<HTMLTextAreaElement>("textbox", { name: "Line" }).map(({ value }) => value);
    expect(lines).toEqual([STARTER.line, "Three. Two. Basta.", "…Nonna?"]);
    expect(store.list("scene", film()).map(({ data }) => data.title)).toEqual(["The call", "Launch", "The knock"]);
    expect(saved()).toMatchObject({ status: "open", at: "iterate", passed: [] });
    expect(jobs()).toEqual([]);
  });

  it("can undo sample scenes and add them again cleanly without jumping past Rough Cut", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("Use sample scenes");
    await heading("This is your rough cut.");
    await settled(store);
    expect(store.list("scene", film())).toHaveLength(3);

    await userEvent.keyboard(UNDO);
    await heading("Grow it to three scenes.");
    await settled(store);
    expect(store.list("scene", film()).map(({ data }) => data.title)).toEqual(["The call"]);

    await press("Use sample scenes");
    await heading("This is your rough cut.");
    await settled(store);
    expect(store.list("scene", film()).map(({ data }) => data.title)).toEqual(["The call", "Launch", "The knock"]);
    expect(saved()).toMatchObject({ status: "open", at: "iterate", passed: [] });

    await reload();
    await heading("This is your rough cut.");
    expect(store.list("scene", film()).map(({ data }) => data.title)).toEqual(["The call", "Launch", "The knock"]);
  });

  it("keeps concurrent retries after undo idempotent across two stores", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("Use sample scenes");
    await heading("This is your rough cut.");
    await settled(store);

    await userEvent.keyboard(UNDO);
    await heading("Grow it to three scenes.");
    await settled(store);
    expect(store.list("scene", film()).map(({ data }) => data.title)).toEqual(["The call"]);

    const id = film();
    const other = await Store.open({ database: `welcome-other-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
    other.start();
    await waitFor(() => expect(other.hasProject(id)).toBe(true));

    try {
      const [first, second] = await Promise.all([addSampleScenes(store, id), addSampleScenes(other, id)]);
      expect([first, second]).toEqual([true, true]);
      await settled(store);
      await settled(other);
      const liveScenes = [...studio.entities.values()].filter(({ kind, projectId, deleted }) => kind === "scene" && projectId === id && !deleted);
      expect(liveScenes.map(({ data }) => (data as { title?: string }).title).sort()).toEqual(["Launch", "The call", "The knock"]);
    } finally {
      other.close();
    }
  });

  it("skips a partially used sample generation after partial delete, restore, full delete, and fresh reload", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("Use sample scenes");
    await heading("This is your rough cut.");
    await settled(store);

    const id = film();
    const knock = store.list("scene", id).find(({ data }) => data.title === "The knock");
    expect(knock).toBeDefined();
    act(() => void deleteScenes(store, [knock!.id]));
    await settled(store);
    expect(await addSampleScenes(store, id)).toBe(true);
    await settled(store);
    expect(store.list("scene", id).map(({ data }) => data.title).sort()).toEqual(["Launch", "The call", "The knock"]);

    const bothSamples = store.list("scene", id).filter(({ data }) => data.title !== "The call").map(({ id: sceneId }) => sceneId);
    act(() => void deleteScenes(store, bothSamples));
    await settled(store);

    // Fresh device/context with no local outbox or undo history.
    cleanup();
    store.close();
    database = `welcome-fresh-${newId()}`;
    await open();
    show();
    await heading("Grow it to three scenes.");
    await press("Use sample scenes");
    await heading("This is your rough cut.");
    await settled(store);
    const liveScenes = [...studio.entities.values()].filter(({ kind, projectId, deleted }) => kind === "scene" && projectId === id && !deleted);
    expect(liveScenes.map(({ data }) => (data as { title?: string }).title).sort()).toEqual(["Launch", "The call", "The knock"]);
  });

  it("does not jump to Shoot when I’ll write them is chosen while sample frames are still loading", async () => {
    let releaseLaunch: (() => void) | undefined;
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path.endsWith("call.webp")) return new Response(PICTURE, { headers: { "Content-Type": "image/webp" } });
      if (path.endsWith("launch.webp")) {
        await new Promise<void>((resolve) => {
          releaseLaunch = resolve;
        });
        return new Response(LAUNCH, { headers: { "Content-Type": "image/webp" } });
      }
      if (path.endsWith("knock.webp")) return new Response(KNOCK, { headers: { "Content-Type": "image/webp" } });
      throw new TypeError(`Nothing may be asked of ${path}`);
    }));
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("Use sample scenes");
    await waitFor(() => expect(releaseLaunch).toBeDefined());
    await press("I’ll write them");
    await heading("This is your rough cut.");
    releaseLaunch?.();
    await settled(store);
    await heading("This is your rough cut.");
    expect(saved()).toMatchObject({ status: "open", at: "iterate", passed: ["writer"] });
    expect(store.list("scene", film()).map(({ data }) => data.title)).toEqual(["The call"]);
  });

  it("refuses a missing or non-WebP sample frame instead of uploading error text", async () => {
    vi.stubGlobal("fetch", vi.fn(async (path: string) => {
      if (path.endsWith("call.webp")) return new Response(PICTURE, { headers: { "Content-Type": "image/webp" } });
      if (path.endsWith("launch.webp")) return new Response("Frame unavailable", { status: 404, headers: { "Content-Type": "text/plain" } });
      if (path.endsWith("knock.webp")) return new Response(KNOCK, { headers: { "Content-Type": "image/webp" } });
      throw new TypeError(`Nothing may be asked of ${path}`);
    }));
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("Use sample scenes");
    expect(await screen.findByText(/can’t be reached/)).toBeTruthy();
    await heading("Grow it to three scenes.");
    expect(store.list("scene", film())).toHaveLength(1);
    const uploadedNames = [...studio.entities.values()].filter(({ kind }) => kind === "asset").map(({ data }) => (data as { name?: string }).name);
    expect(uploadedNames).not.toContain("Launch.webp");
  });

  it("comes back to the same step and the same edits after a crash", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("I’ll write them");
    await heading("This is your rough cut.");
    await userEvent.type(screen.getByRole("textbox", { name: "Line" }), " Ever.");
    await waitFor(() => expect(saved()?.at).toBe("iterate"));
    await settled(store);
    const before = beat();
    await reload();
    await heading("This is your rough cut.");
    expect(beat()).toEqual(before);
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Line" }).value).toBe(`${STARTER.line} Ever.`);
    expect(projects()).toHaveLength(1);

    // What is there has the last word: with no edit left, the first edit is what is next.
    act(() => void store.change("Start over", (tx) => tx.patch("beat", idsOf(film()).beat, { line: STARTER.line, move: null })));
    await heading("Move in on it.");
    expect(saved()?.at).toBe("iterate");
  });

  it("brings back what they said before a crash, with the microphone still off", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("I’ll write them");
    await heading("This is your rough cut.");
    await waitFor(() => expect(saved()?.at).toBe("iterate"));
    await settled(store);
    const { beat: id } = idsOf(film());
    cleanup();
    store.close();
    // The page went away after these words were kept, and before the line had them.
    keepWords({ whenSaved: () => undefined } as unknown as Store, `alm.line-said.${id}`, STARTER.line, "Somebody ate it.");
    await open();
    show();
    await heading("This is your rough cut.");
    await waitFor(() => expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Line" }).value).toBe("Somebody ate it."));
    expect(screen.getByRole("textbox", { name: "Line" }).closest(".welcome-spoken")).toBeNull();
    await settled(store);
    expect(studio.entities.get(id)?.data).toMatchObject({ line: "Somebody ate it." });
    await waitFor(() => expect(localStorage.getItem(`alm.line-said.${id}`)).toBeNull());
  });

  it("goes back to where they were once the picture is there again", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await press("I’ll write them");
    await heading("This is your rough cut.");
    act(() => void store.change("Clear", (tx) => tx.patch("scene", idsOf(film()).scene, { frameAssetId: null })));
    await heading(WELCOME_HEADING);
    await press("Use this one");
    await heading("This is your rough cut.");
    await settled(store);
    expect(saved()?.at).toBe("iterate");
  });

  it("plays, reorders and asks for the microphone without recording anything", async () => {
    const stop = vi.fn();
    const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop }] }) as unknown as MediaStream);
    vi.stubGlobal("navigator", Object.assign(Object.create(navigator) as object, { mediaDevices: { getUserMedia } }));
    await start();
    const { projectId } = saved() ?? begin();
    await studio.write({ label: "Write", ops: [
      { op: "create", kind: "scene", id: "s2", projectId, data: { order: "b0", title: "", status: "open", action: "", sound: "" } },
      { op: "create", kind: "beat", id: "b2", projectId, data: { sceneId: "s2", order: "a0", line: "Second.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } },
    ] });
    await press("Continue");
    await press("I’ll write them");
    await heading("This is your rough cut.");
    const lines = () => screen.getAllByRole<HTMLTextAreaElement>("textbox", { name: "Line" }).map(({ value }) => value);
    expect(lines()).toEqual([STARTER.line, "Second."]);
    await press("Move scene 2 up");
    await waitFor(() => expect(lines()).toEqual(["Second.", STARTER.line]));

    expect(screen.queryByRole("button", { name: "Talk" })).toBeNull();
    expect(screen.getByText("Enabling your microphone won’t start a recording.")).toBeTruthy();
    expect(getUserMedia).not.toHaveBeenCalled();
    await press("Enable microphone");
    expect(await screen.findAllByRole("button", { name: "Talk" })).toHaveLength(2);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(studio.memos.size).toBe(0);

    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard(" ");
    expect(document.querySelector<HTMLElement>(".projectionist")?.dataset.state).toBe("projecting");
  });
});

describe("leaving", () => {
  it("has a way out on every step, which keeps the film, and a way back in Settings", async () => {
    await start();
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");
    await press("Skip onboarding");
    await screen.findByRole("heading", { level: 1, name: "Home" });
    await waitFor(() => expect(saved()).toMatchObject({ status: "skipped", at: "writer" }));
    await waitFor(() => expect(document.querySelector(".home .cover h3 a")?.textContent).toBe(STARTER.title));
    expect(screen.queryByRole("button", { name: "Continue setup" })).toBeNull();

    act(() => go("/settings"));
    await userEvent.click(await screen.findByRole("button", { name: "Continue setup" }));
    await heading("Grow it to three scenes.");
    await waitFor(() => expect(saved()?.status).toBe("open"));
    expect(factsOf(store, film())).toMatchObject({ hasPicture: true, isChanged: true, scenes: 1 });

    // Left in the middle some other way, Home has the way back.
    act(() => go("/"));
    await userEvent.click(await screen.findByRole("button", { name: "Continue setup" }));
    await heading("Grow it to three scenes.");
  });

  it("waits for the studio before it goes by what this device remembers", async () => {
    await start();
    await press("Skip onboarding");
    await screen.findByRole("heading", { level: 1, name: "Home" });
    await waitFor(() => expect(saved()?.status).toBe("skipped"));
    await settled(store);
    cleanup();
    store.close();
    // Another device went on with it.
    studio.settings.settings.onboarding = { ...(saved() ?? begin()), status: "open" };
    go("/welcome");
    await open();
    expect(store.settings.now.onboarding?.status).toBe("skipped");
    show();
    await heading("Move in on it.");
    expect(here()).toMatchObject({ page: "welcome" });
  });

  it("can be skipped before there is anything", async () => {
    await open();
    show();
    await heading(WELCOME_HEADING);
    await press("Skip onboarding");
    await screen.findByRole("heading", { level: 1, name: "Home" });
    await waitFor(() => expect(saved()).toMatchObject({ status: "skipped", at: "picture" }));
    expect(projects()).toEqual([]);
    await reload();
    await waitFor(() => expect(store.settings.told).not.toBeNull());
    expect(here()).toMatchObject({ page: "home" });
  });
});

describe("the downloads", () => {
  const say = (id: string, now: Partial<ToolEntry>) =>
    act(() => void studio.setTools({ entries: studio.tools.entries.map((entry) => (entry.id === id ? ({ ...entry, ...now } as ToolEntry) : entry)), ...(now.status === "error" && { wanted: studio.tools.wanted.filter((each) => each !== id) }) }));
  const tools = async () => within(await screen.findByRole("region", { name: "On this computer" }));

  it("goes on in the background, step by step, and holds up nothing", async () => {
    await start();
    const line = await tools();
    expect(studio.tools.wanted).toEqual([]);
    await userEvent.click(line.getByRole("button", { name: "Accept Recommended Defaults" }));
    await waitFor(() => expect(studio.tools.wanted).toEqual(["ffmpeg", "espeak-phonemizer", "kokoro-82m"]));
    expect(studio.tools.selection).toEqual({ tts: "recommended", stt: "none" });
    say("kokoro-82m", { status: "downloading", doneBytes: 120_000_000, totalBytes: 333_000_000 });
    expect(await line.findByText("120 MB of 333 MB, 36%")).toBeTruthy();
    expect(line.getByRole<HTMLProgressElement>("progressbar", { name: "Downloading Kokoro" }).value).toBe(120_000_000);
    await waitFor(() => expect(document.querySelector<HTMLElement>(".projectionist")?.dataset.state).toBe("threading"));

    // Meanwhile the film goes on.
    await aimAt(0.7, 0.45);
    await press("Continue");
    await heading("Grow it to three scenes.");

    await press("Pause Kokoro");
    await waitFor(() => expect(studio.tools.wanted).not.toContain("kokoro-82m"));
    say("ffmpeg", { status: "error", error: "The line went away." });
    expect(await line.findByText("The line went away.")).toBeTruthy();
    await press("Try again to download FFmpeg, 57 MB");
    await waitFor(() => expect(studio.tools.wanted).toContain("ffmpeg"));
  });

  it("can be turned down", async () => {
    await start();
    const line = await tools();
    await userEvent.click(line.getByRole("button", { name: "Skip local models" }));
    await waitFor(() => expect(studio.tools).toMatchObject({ decided: true, selection: { tts: "none", stt: "none" }, wanted: [] }));
    expect(await line.findByRole("button", { name: "Download FFmpeg, 57 MB" })).toBeTruthy();
  });

  it("leaves every choice about this computer to the director", async () => {
    await start();
    const line = await tools();
    for (const name of ["Accept Recommended Defaults", "Skip local models"]) expect(line.getByRole("button", { name }).dataset).toHaveProperty("final");
    expect(line.getByRole("checkbox", { name: /Whisper, small dictation/ }).dataset).toHaveProperty("final");
    await userEvent.click(line.getByRole("button", { name: "Accept Recommended Defaults" }));
    for (const button of await line.findAllByRole("button", { name: /^Pause/ })) expect(button.dataset).toHaveProperty("final");
  });
});
