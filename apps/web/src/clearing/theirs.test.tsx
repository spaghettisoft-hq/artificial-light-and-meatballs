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

/** Tries every way there is for Splicey, with a yes in the director's words, and says how each went. */
async function tryAll(names: readonly (string | RegExp)[], role = "button"): Promise<void> {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  const elements = names.flatMap((name) => screen.getAllByRole(role, { name }));
  expect(elements.length).toBeGreaterThanOrEqual(names.length);
  const before = JSON.stringify([...studio.entities]);
  const { controls } = controlsNow();
  const answers: AskAnswer[] = [];
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(answer));
  const hands = new Hands(store, { page: "me", told: () => ({ words: "Yes, sign it off.", known: { map: undefined, replies: [] } }), point: () => undefined, did: () => undefined });
  const seen = [...lookAround(store).seen.values()];
  for (const element of elements) {
    const says = element.getAttribute("data-agent-confirm");
    expect(says, element.outerHTML).toBeTruthy();
    const mine = controls.filter(({ onlyDirector }) => onlyDirector !== undefined && says?.startsWith(onlyDirector.replace(/…$/, "")));
    for (const { ref, actions } of mine) {
      expect(actions).toEqual([]);
      expect(await executeUiAction({ ref, action: "press" })).toMatchObject({ isDone: false, says: expect.stringMatching(/^Only the director can do this/) });
    }
    const thing = seen.find((each) => each.element === element)?.thing;
    expect(thing, element.outerHTML).toMatchObject({ isFinal: true });
    act(() => store.asks.hear({ id: `ask-${answers.length}`, jobId: "job", page: "me", ask: { do: "press", name: thing?.name ?? "" } }));
    const count = answers.length + 1;
    await waitFor(() => expect(answers).toHaveLength(count), { timeout: 5_000 });
    expect(answers.at(-1)).toMatchObject({ isDone: false, says: expect.stringMatching(/^Only the director can press that/) });
  }
  hands.close();
  await settled(store);
  expect(JSON.stringify([...studio.entities])).toBe(before);
}

it("lets nobody but the director say what is ours, who agreed and who is signed off", async () => {
  const workspace = store.get("brand", "kit");
  render(<StoreProvider store={store}><Question title="Before everyone sees it" problems={problems} {...(workspace && { workspace })} /></StoreProvider>);
  await tryAll(["All of this is ours, use it", "We may use it", "We may use them", "Sign off Elon Musk", /^They said yes, and they’re in Whistle-Stop’s cast$/]);
  // What the one press is about is said with these, so nobody puts back what the director left out.
  await tryAll(["Bruno", "drawing.png"], "checkbox");
  await userEvent.click(screen.getByRole("checkbox", { name: "Bruno" }));
  await tryAll(["Bruno"], "checkbox");
  expect(screen.getByRole("checkbox", { name: "Bruno" }).getAttribute("aria-checked")).toBe("false");
  await tryAll(["The rest is ours, use it"]);
  // Their own finger does it.
  await userEvent.click(screen.getByRole("button", { name: "Sign off Elon Musk" }));
  await waitFor(() => expect(store.get("character", "musk")?.data.likeness).toBe("parodySigned"));
});

it("lets nobody else choose the rights of a file", async () => {
  const onChoose = vi.fn();
  render(<StoreProvider store={store}><RightsChoice value="unknown" onChoose={onChoose} /></StoreProvider>);
  await tryAll([/Cleared/, /Temp/, /Unknown/, /Blocked/]);
  expect(onChoose).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /Cleared/ }));
  expect(onChoose).toHaveBeenCalledWith("cleared");
});

it("lets nobody else say that somebody agreed to be shown", async () => {
  const musk = store.get("character", "musk");
  render(<StoreProvider store={store}>{musk && <Likeness character={musk} />}</StoreProvider>);
  await userEvent.click(screen.getByRole("button", { expanded: false }));
  // There is no top layer here, so the open menu counts as hidden. What stops Splicey is on each choice.
  const choices = screen.getAllByRole("menuitemradio", { hidden: true });
  expect(choices.length).toBeGreaterThan(2);
  for (const choice of choices) expect([choice.dataset.final, choice.dataset.agentConfirm], choice.outerHTML).toEqual(["", expect.stringMatching(/^Says about Elon Musk: /)]);
});
