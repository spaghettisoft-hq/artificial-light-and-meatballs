import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { Likeness } from "../cast/Likeness";
import { RightsChoice } from "../library/RightsChoice";
import type { DataOf, ExportProblem } from "../protocol";
import type { AskAnswer } from "../protocol/splicey";
import { executeUiAction, startUiAgent } from "../splicey/agent";
import { controlsNow } from "../splicey/controls";
import { Hands } from "../splicey/hands";
import { lookAround } from "../splicey/map";
import { type Store, StoreProvider } from "../store";
import { openFilm, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { Question } from "./Question";

let store: Store;
let studio: FakeStudio;
const file = (name: string, more: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({ sha256: name, name, mime: "image/png", bytes: 1, media: "image", rights: "unknown", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more });
const person = (name: string, more: Partial<DataOf<"character">> = {}): DataOf<"character"> => ({ name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "parodyPending", ...more });
const problems: ExportProblem[] = [
  ...["drawn", "stock", "mine", "mine2"].map((id) => ({ code: "rights_unknown", message: "", kind: "asset" as const, id })),
  ...["bruno", "percy", "musk"].map((id) => ({ code: "parody_unsigned", message: "", kind: "character" as const, id })),
];

beforeAll(startUiAgent);
beforeEach(async () => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  ({ store, studio } = await openFilm([{ id: "s1", title: "Kitchen" }]));
  await studio.write({ label: "Seed", ops: [
    { op: "create", kind: "asset", id: "drawn", projectId: null, data: file("drawing.png", { origin: "generated", rightsNote: "Made with gpt-image, 2026-12-23." }) },
    { op: "create", kind: "asset", id: "stock", projectId: null, data: file("street.jpg", { sourceUrl: "https://www.pexels.com/photo/1" }) },
    { op: "create", kind: "asset", id: "mine", projectId: null, data: file("IMG_1.jpg") },
    { op: "create", kind: "asset", id: "mine2", projectId: null, data: file("IMG_2.jpg") },
    { op: "create", kind: "brand", id: "kit", projectId: null, data: { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], castIds: ["bruno"] } },
    { op: "create", kind: "character", id: "bruno", projectId: null, data: person("Bruno") },
    { op: "create", kind: "character", id: "percy", projectId: null, data: person("Percy", { stage: "approved" }) },
    { op: "create", kind: "character", id: "musk", projectId: null, data: person("Elon Musk", { stage: "approved" }) },
  ] });
  await act(async () => { while (!store.get("character", "musk")) await new Promise((resolve) => setTimeout(resolve, 5)); });
});
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await settled(store); store.close(); });

/** Confirms none of these likeness/rights controls carry Splicey director-only locks. */
function expectUnlocked(names: readonly (string | RegExp)[], role = "button"): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  const elements = names.flatMap((name) => screen.getAllByRole(role, { name }));
  expect(elements.length).toBeGreaterThanOrEqual(names.length);
  const seen = [...lookAround(store).seen.values()];
  for (const element of elements) {
    expect(element.getAttribute("data-agent-confirm"), element.outerHTML).toBeNull();
    expect(element.getAttribute("data-final"), element.outerHTML).toBeNull();
    const thing = seen.find((each) => each.element === element)?.thing;
    expect(thing?.isFinal, element.outerHTML).toBeUndefined();
  }
}

it("does not lock clearing controls behind director-only Splicey guards", async () => {
  const workspace = store.get("brand", "kit");
  render(<StoreProvider store={store}><Question title="Before everyone sees it" problems={problems} {...(workspace && { workspace })} /></StoreProvider>);
  expectUnlocked(["All of this is ours, use it", "We may use it", "We may use them", "Sign off Elon Musk", /^They said yes, and they’re in Whistle-Stop’s cast$/]);
  expectUnlocked(["Bruno", "drawing.png"], "checkbox");

  // Splicey can press a clearing button through Hands without being blocked by isFinal.
  const answers: AskAnswer[] = [];
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(answer));
  const hands = new Hands(store, { page: "me", told: () => ({ words: "Sign off Elon Musk.", known: { map: undefined, replies: [] } }), point: () => undefined, did: () => undefined });
  const signOff = screen.getByRole("button", { name: "Sign off Elon Musk" });
  const thing = [...lookAround(store).seen.values()].find((each) => each.element === signOff)?.thing;
  expect(thing).toBeDefined();
  act(() => store.asks.hear({ id: "ask-0", jobId: "job", page: "me", ask: { do: "press", name: thing?.name ?? "" } }));
  await waitFor(() => expect(answers).toHaveLength(1), { timeout: 5_000 });
  expect(answers[0]).toMatchObject({ isDone: true });
  await waitFor(() => expect(store.get("character", "musk")?.data.likeness).toBe("parodySigned"));
  hands.close();
});

it("does not lock file rights choices behind director-only Splicey guards", async () => {
  const onChoose = vi.fn();
  render(<StoreProvider store={store}><RightsChoice value="unknown" onChoose={onChoose} /></StoreProvider>);
  expectUnlocked([/Cleared/, /Temp/, /Unknown/, /Blocked/]);
  const { controls } = controlsNow();
  const cleared = controls.find(({ label }) => label === "Cleared");
  if (cleared) {
    expect(await executeUiAction({ ref: cleared.ref, action: "press" })).toMatchObject({ isDone: true });
    expect(onChoose).toHaveBeenCalledWith("cleared");
  } else {
    await userEvent.click(screen.getByRole("button", { name: /Cleared/ }));
    expect(onChoose).toHaveBeenCalledWith("cleared");
  }
});

it("does not lock character likeness controls behind director-only Splicey guards", async () => {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  const musk = store.get("character", "musk");
  render(<StoreProvider store={store}>{musk && <Likeness character={musk} />}</StoreProvider>);
  const signOff = screen.getByRole("button", { name: /Sign off Elon Musk/ });
  expect([signOff.dataset.final, signOff.dataset.agentConfirm]).toEqual([undefined, undefined]);
  // A stray manual click still requires a deliberate hold.
  await userEvent.click(signOff);
  expect(store.get("character", "musk")?.data.likeness).toBe("parodyPending");
  await userEvent.click(screen.getByRole("button", { expanded: false }));
  const choices = screen.getAllByRole("menuitemradio", { hidden: true });
  expect(choices.length).toBeGreaterThan(2);
  expect(choices.some((choice) => /Signed off/.test(choice.textContent ?? ""))).toBe(true);
  for (const choice of choices) expect([choice.dataset.final, choice.dataset.agentConfirm], choice.outerHTML).toEqual([undefined, undefined]);

  // An authorized Splicey press on Hold to sign off actually persists parodySigned.
  const answers: AskAnswer[] = [];
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(answer));
  const hands = new Hands(store, { page: "me", told: () => ({ words: "Sign off Elon Musk.", known: { map: undefined, replies: [] } }), point: () => undefined, did: () => undefined });
  const thing = [...lookAround(store).seen.values()].find((each) => each.element === signOff)?.thing;
  expect(thing).toBeDefined();
  act(() => store.asks.hear({ id: "ask-likeness", jobId: "job", page: "me", ask: { do: "press", name: thing?.name ?? "" } }));
  await waitFor(() => expect(answers).toHaveLength(1), { timeout: 5_000 });
  expect(answers[0]).toMatchObject({ isDone: true });
  await waitFor(() => expect(store.get("character", "musk")?.data.likeness).toBe("parodySigned"));
  hands.close();
});
