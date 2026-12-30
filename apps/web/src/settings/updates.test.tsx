import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { newId } from "../protocol";
import { type Settings as Chosen, settings } from "../protocol/settings";
import type { Ask, AskAnswer } from "../protocol/splicey";
import { executeUiAction, startUiAgent } from "../splicey/agent";
import { controlsNow } from "../splicey/controls";
import { Hands } from "../splicey/hands";
import { lookAround } from "../splicey/map";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import Settings from "./Settings";
import { forget } from "./undo";

let studio: FakeStudio;
let store: Store;
let sent: unknown[];

// What main.tsx does, before anything renders.
beforeAll(startUiAgent);
beforeEach(async () => {
  localStorage.clear();
  forget();
  studio = new FakeStudio();
  sent = [];
  const listen = (path: string, init?: RequestInit) => {
    if (path === "/api/settings" && init?.method === "PATCH") sent.push(JSON.parse(String(init.body)));
    return studio.fetch(path, init);
  };
  store = await Store.open({ database: `updates-${newId()}`, api: new Api(listen) });
  store.start();
  render(
    <StoreProvider store={store}>
      <Settings />
    </StoreProvider>,
  );
  await waitFor(() => expect(studio.requests).toContain("GET /api/settings"));
  await userEvent.click(within(screen.getByRole("navigation", { name: "Settings" })).getByRole("button", { name: /^App/ }));
  await userEvent.click(screen.getByRole("button", { name: /^Updates/ }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.close();
});

const channel = (name: RegExp) => within(screen.getByRole("radiogroup", { name: "Channel" })).getByRole<HTMLInputElement>("radio", { name });
const stable = () => channel(/^Stable/);
const nightly = () => channel(/^Nightly/);
const saved = () => studio.settings.settings.updateChannel;

it("is Stable until the director says Nightly, and goes back the same way", async () => {
  expect([stable().checked, nightly().checked]).toEqual([true, false]);
  expect(screen.getByText(/things may break\./)).toBeTruthy();
  expect(screen.getByText(/^When you go back to Stable, you keep the version you have until a newer Stable release is out/)).toBeTruthy();
  await userEvent.click(stable());
  expect(sent).toEqual([]);

  await userEvent.click(nightly());
  await waitFor(() => expect(saved()).toBe("nightly"));
  expect([stable().checked, nightly().checked]).toEqual([false, true]);
  await userEvent.click(stable());
  await waitFor(() => expect(saved()).toBe("stable"));
  expect(sent).toEqual([{ updateChannel: "nightly" }, { updateChannel: "stable" }]);

  // Another device chooses.
  act(() => void studio.set({ updateChannel: "nightly" }));
  await waitFor(() => expect(nightly().checked).toBe(true));
});

it("shows the channel that holds when a choice doesn’t arrive", async () => {
  studio.isDown = true;
  await userEvent.click(nightly());
  await waitFor(() => expect(store.notice?.text).toMatch(/can’t be reached/));
  expect(stable().checked).toBe(true);
});

it("takes what it doesn’t know for Stable, as the studio does", () => {
  const read = (chosen: object): Chosen["updateChannel"] => settings.parse(chosen).updateChannel;
  expect([{}, { updateChannel: "hourly" }, { updateChannel: null }, { updateChannel: "nightly" }].map(read)).toEqual(["stable", "stable", "stable", "nightly"]);
});

it("leaves the channel to the director, whichever way Splicey tries", async () => {
  // There is no layout here, so everything is on the screen.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  const inputs = [stable(), nightly()];

  // Through the UI SDK, by `snapshot` and `act`. It doesn't know a plain input, and so has no way to one.
  const { controls } = controlsNow();
  for (const input of inputs) {
    const label = input.getAttribute("aria-label") ?? "";
    expect(input.dataset).toMatchObject({ final: "", agentConfirm: expect.any(String) });
    expect(controls.some((each) => each.label === label && each.actions.length > 0), label).toBe(false);
    for (const step of [{ ref: label, action: "press" }, { ref: label, action: "setValue", args: [true] }]) expect(await executeUiAction(step), label).toMatchObject({ isDone: false });
  }

  // Splicey's hands do find an input, on the map of the screen.
  const seen = [...lookAround(store).seen.values()];
  const things = inputs.map((element) => seen.find((each) => each.element === element)?.thing);
  for (const thing of things) expect(thing).toMatchObject({ isFinal: true });
  const answers: AskAnswer[] = [];
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(answer));
  const hands = new Hands(store, { page: "me", told: () => ({ words: "Yes, do it.", known: { map: undefined, replies: [] } }), point: () => undefined, did: () => undefined });
  for (const [index, thing] of things.entries()) {
    const ask: Ask = { do: "press", name: thing?.name ?? "" };
    act(() => store.asks.hear({ id: `ask-${index}`, jobId: "job", page: "me", ask }));
    await waitFor(() => expect(answers).toHaveLength(index + 1), { timeout: 5_000 });
    expect(answers[index]).toMatchObject({ isDone: false, says: expect.stringContaining("Only the director can press that") });
  }
  hands.close();
  expect([stable().checked, nightly().checked, saved()]).toEqual([true, false, "stable"]);
  expect(sent).toEqual([]);
});
