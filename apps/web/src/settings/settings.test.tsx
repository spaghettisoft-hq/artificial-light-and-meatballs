import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newId } from "../protocol";
import type { ModelStanding } from "../protocol/settings";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import Settings from "./Settings";
import { standingOf, versionOf } from "./words";

let studio: FakeStudio;
let database: string;
const opened: Store[] = [];
const openStore = async () => {
  const store = await Store.open({ database, api: new Api(studio.fetch) });
  opened.push(store);
  return store;
};
const show = (store: Store) =>
  render(
    <StoreProvider store={store}>
      <Settings />
    </StoreProvider>,
  );
const line = (name: string) => within(screen.getByRole(/writ/i.test(name) ? "group" : "radiogroup", { name }));
const writers = () => line("Written by").getAllByRole<HTMLInputElement>("checkbox").filter((each) => each.checked).map((each) => each.getAttribute("aria-label"));
const patches = () => studio.requests.filter((each) => each === "PATCH /api/settings").length;

beforeEach(() => {
  studio = new FakeStudio();
  database = `settings-${newId()}`;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const store of opened.splice(0)) store.close();
});

it("starts as the studio does things today, and a choice is there on every device", async () => {
  const store = await openStore();
  store.start();
  show(store);
  await waitFor(() => expect(studio.requests).toContain("GET /api/settings"));
  expect(writers()).toEqual(["Claude", "GPT", "Gemini"]);
  expect(line("Drawn by").getByRole<HTMLInputElement>("radio", { name: "Four at a time" }).checked).toBe(true);
  expect(line("Edited by").getByRole<HTMLInputElement>("radio", { name: "Claude" }).checked).toBe(true);
  // Nothing waits for his yes, so nobody has a final say.
  expect(screen.queryByRole("radiogroup", { name: "Final say" })).toBeNull();
  expect(line("Voiced by").getByRole<HTMLInputElement>("radio", { name: "ElevenLabs" }).disabled).toBe(true);

  await userEvent.click(line("Drawn by").getByRole("radio", { name: "Four at a time" }));
  await waitFor(() => expect(studio.settings.settings.drawingsAtOnce).toBe(4));
  // Another device changes something else, and this page follows while it is open.
  act(() => void studio.set({ editor: "openai", talkKey: "ctrl" }));
  await waitFor(() => expect(line("On your cue").getByRole<HTMLInputElement>("radio", { name: /Control|^Ctrl/ }).checked).toBe(true));
  expect(store.settings.now).toMatchObject({ drawingsAtOnce: 4, editor: "openai", talkKey: "ctrl" });

  // The next start has them before the studio answers.
  studio.isDown = true;
  expect((await openStore()).settings.now).toMatchObject({ drawingsAtOnce: 4, editor: "openai", talkKey: "ctrl" });
});

it("keeps every one of several quick choices, and never lets the last writer go", async () => {
  const store = await openStore();
  store.start();
  show(store);
  await waitFor(() => expect(studio.requests).toContain("GET /api/settings"));
  const press = (name: string) => userEvent.click(line("Written by").getByRole("checkbox", { name }));
  await press("Claude");
  await press("Gemini");
  expect(writers()).toEqual(["GPT"]);
  await press("GPT");
  expect(writers()).toEqual(["GPT"]);
  expect(line("Written by").getByRole("checkbox", { name: "GPT" }).getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText(/Somebody has to, so the last one stays/)).toBeTruthy();
  await waitFor(() => expect(studio.settings.settings.writers).toEqual(["openai"]));
  // Nothing went out for the press that changed nothing.
  expect(patches()).toBeLessThanOrEqual(2);
});

it("takes a choice back that never arrived, and says so", async () => {
  const store = await openStore();
  store.start();
  show(store);
  await waitFor(() => expect(studio.requests).toContain("GET /api/settings"));
  studio.isDown = true;
  await userEvent.click(line("Drawn by").getByRole("radio", { name: "Two at a time" }));
  await waitFor(() => expect(store.notice?.text).toMatch(/^The studio can’t be reached, so that didn’t change/));
  expect(line("Drawn by").getByRole<HTMLInputElement>("radio", { name: "Four at a time" }).checked).toBe(true);
  // The studio's own reason counts more than ours.
  studio.isDown = false;
  store.settings.change({ roughVoices: "elevenlabs" });
  await waitFor(() => expect(store.notice?.text).toBe("ElevenLabs needs a cap first."));
  expect(store.settings.now.roughVoices).toBe("own");
});

it("shows what an older studio works by, and still has his choices when the newer one is back", async () => {
  studio.set({ drawingsAtOnce: 1 });
  const first = await openStore();
  await first.settings.load();
  let isOld = true;
  const old = (path: string, init?: RequestInit) => (isOld && path === "/api/settings" ? Promise.resolve(Response.json({ error: { code: "not_found", message: "There is nothing here." } }, { status: 404 })) : studio.fetch(path, init));
  const store = await Store.open({ database, api: new Api(old) });
  opened.push(store);
  await store.settings.load();
  expect(store.settings.now.drawingsAtOnce).toBe(4);
  store.settings.change({ drawingsAtOnce: 3 });
  await waitFor(() => expect(store.notice?.text).toMatch(/^The studio went back to an older version/));
  expect(store.settings.now.drawingsAtOnce).toBe(4);
  isOld = false;
  await store.settings.load();
  expect(store.settings.now.drawingsAtOnce).toBe(1);
});

it("doesn't let an answer from before a choice undo it", async () => {
  const held: (() => void)[] = [];
  const slow = (path: string, init?: RequestInit) =>
    path === "/api/settings" && !init?.method
      ? studio.fetch(path, init).then((answer) => new Promise<Response>((done) => held.push(() => done(answer))))
      : studio.fetch(path, init);
  const store = await Store.open({ database, api: new Api(slow) });
  opened.push(store);
  const early = store.settings.load();
  await waitFor(() => expect(held).toHaveLength(1));
  store.settings.change({ drawingsAtOnce: 1 });
  expect(store.settings.now.drawingsAtOnce).toBe(1);
  await waitFor(() => expect(held).toHaveLength(2));
  held[0]?.();
  await early;
  expect(store.settings.now.drawingsAtOnce).toBe(1);
  held[1]?.();
  await waitFor(() => expect(studio.settings.settings.drawingsAtOnce).toBe(1));
  expect(store.settings.now.drawingsAtOnce).toBe(1);
});

it("says who can't work, what happens without them and what is left of the week", async () => {
  const model = (vendor: ModelStanding["vendor"], name: string, state: ModelStanding["state"]): ModelStanding => ({ vendor, model: name, state, until: null });
  studio.set({}, {
    models: [model("anthropic", "claude-opus-5-5", "ready"), model("openai", "gpt-6.2-astra", "ready"), model("google", "gemini-4-neon", "signIn")],
    allowances: { codex: { windows: [{ usedPercent: 42, resetsAt: null, minutes: 10_080 }, { usedPercent: 3, resetsAt: null, minutes: 300 }], drawUntil: 80 }, google: { windows: [{ usedPercent: 10, resetsAt: null, minutes: 10_080 }], drawUntil: 80 } },
  });
  const store = await openStore();
  store.start();
  show(store);
  await waitFor(() => expect(screen.getByText("58% of the week is left.")).toBeTruthy());
  expect(line("Written by").getByText("Ready, Opus 5.5")).toBeTruthy();
  expect(line("Written by").getByText("Ready, 6.2 Astra")).toBeTruthy();
  expect(line("Written by").getByText("Not signed in")).toBeTruthy();
  expect(screen.getByText("Gemini can’t write right now, so Claude and GPT write without it. Sign in to Gemini on the worker’s Mac.")).toBeTruthy();
  expect(screen.getByText(/At 20% drawings wait/)).toBeTruthy();
});

it("has Gemini draw instead, and says what it is sent and what is left of its week", async () => {
  studio.set({}, { allowances: { google: { windows: [{ usedPercent: 10, resetsAt: null, minutes: 10_080 }], drawUntil: 80 } } });
  const store = await openStore();
  store.start();
  show(store);
  await waitFor(() => expect(studio.requests).toContain("GET /api/settings"));
  expect(line("Drawn by").getAllByRole("radio").slice(0, 2).map((one) => one.getAttribute("aria-label"))).toEqual(["ChatGPT", "Gemini"]);
  expect(line("Drawn by").getByText(/ChatGPT is sent .*photos of real people/)).toBeTruthy();
  await userEvent.click(line("Drawn by").getByRole("radio", { name: "Gemini" }));
  expect(line("Drawn by").getByText(/Gemini is sent .*photos of real people/)).toBeTruthy();
  expect(screen.getByText("90% of the week is left.")).toBeTruthy();
  await waitFor(() => expect(studio.settings.settings.imagesBy).toBe("google"));
});

it("reads a model's name, and a limit that is over is no limit", () => {
  expect(["claude-opus-5-5", "gpt-6.2-astra", "gemini-4-neon", "odd"].map(versionOf)).toEqual(["Opus 5.5", "6.2 Astra", "4 Neon", "odd"]);
  const limit: ModelStanding = { vendor: "openai", model: "gpt-6.2-astra", state: "limit", until: "2026-12-24T03:00:00Z" };
  expect(standingOf(limit, new Date("2026-12-23T03:00:00Z"))).toMatchObject({ isAble: false, words: expect.stringMatching(/^Used up until \w+day/) as string });
  expect(standingOf(limit, new Date("2026-12-24T03:00:01Z"))).toMatchObject({ isAble: true });
});

it("saves the diagnostics under their own name, and only for the director", async () => {
  show(await openStore());
  const saved: { name: string; href: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, href: this.href });
  });
  const blobs: Blob[] = [];
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (blob: Blob) => `blob:${blobs.push(blob)}`, revokeObjectURL: () => undefined }));
  const answers = [
    new Response("broken", { status: 500 }),
    new Response("PK", { headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="alm-diagnostics-20261224-183000.zip"' } }),
  ];
  const asked = vi.fn(async () => answers.shift() ?? Response.error());
  vi.stubGlobal("fetch", asked);

  const button = screen.getByRole("button", { name: "Export diagnostics…" });
  // Splicey sees it and leaves it alone.
  expect(button.dataset).toMatchObject({ final: "", agentConfirm: expect.stringContaining("bug report") });
  await userEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("Help menu"));
  expect(saved).toEqual([]);

  await userEvent.click(button);
  await waitFor(() => expect(saved).toEqual([{ name: "alm-diagnostics-20261224-183000.zip", href: "blob:1" }]));
  expect(await blobs[0]?.text()).toBe("PK");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(asked).toHaveBeenLastCalledWith("/api/diagnostics", { method: "POST", headers: { "X-ALM": "1" } });
});
