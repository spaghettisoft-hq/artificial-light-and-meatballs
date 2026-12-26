import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Ask, AskAnswer } from "../protocol/splicey";
import { go } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { is } from "../ui/is";
import { Hands } from "./hands";
import { lookAround } from "./map";
import { isPrivate, STAYS } from "./private";

let store: Store;
let studio: FakeStudio;
const answers: AskAnswer[] = [];
let hands: Hands;

beforeEach(async () => {
  ({ store, studio } = await openFilm([{ id: "s1", title: "The secret", beats: [{ id: "b1", speaker: "Gail", line: "Nobody hears this." }] }]));
  const film = { ...(studio.entities.get(PROJECT)?.data ?? {}) };
  await studio.write({ label: "Seed", ops: [
    { op: "create", kind: "brand", id: "kit", projectId: null, data: { name: "Hush", version: 1, workspace: "private", logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] } },
    { op: "create", kind: "project", id: "ours", projectId: null, data: { ...film, title: "For everyone" } },
    { op: "create", kind: "project", id: "made-with-it", projectId: null, data: { ...film, title: "Hush, the film", brandId: "kit" } },
  ] });
  await waitFor(() => expect(store.get("project", "made-with-it")).toBeTruthy());
  act(() => void store.change("Keep it", (tx) => tx.patch("project", PROJECT, { workspace: "private" })));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  answers.length = 0;
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(answer));
  hands = new Hands(store, { page: "me", told: () => ({ words: "Do it.", known: { map: undefined, replies: [] } }), point: () => undefined, did: () => undefined });
});
afterEach(() => {
  hands.close();
  cleanup();
  vi.restoreAllMocks();
  store.close();
  go("/");
});

const show = (page: React.ReactNode) => render(<StoreProvider store={store}>{page}</StoreProvider>);
async function ask(what: Ask): Promise<AskAnswer | undefined> {
  const { length } = answers;
  act(() => store.asks.hear({ id: `ask-${length}`, jobId: "job", page: "me", ask: what }));
  await waitFor(() => expect(answers.length).toBe(length + 1), { timeout: 5_000 });
  return answers[length];
}

it("knows what is private: a film, all that is in it, a kit, and what is made with that", () => {
  expect([PROJECT, "s1", "b1", "kit", "made-with-it"].map((id) => isPrivate(store, id))).toEqual([true, true, true, true, true]);
  expect(["ours", "nobody", undefined].map((id) => isPrivate(store, id))).toEqual([false, false, false]);
});

it("leaves it out of a page with other things on it", () => {
  go("/projects");
  show(<>{["ours", PROJECT, "made-with-it"].map((id) => <article key={id} {...is("project", id)}><button type="button">Open {id}</button></article>)}</>);
  const { map } = lookAround(store);
  const said = JSON.stringify(map);
  expect(map.things.filter(({ is: what }) => what === "project").map(({ id }) => id)).toEqual(["ours"]);
  expect(said).not.toMatch(/Hush|made-with-it/);
  expect(said).not.toContain(PROJECT);
});

it("does nothing in such a film and shows nothing of it, and may lead away from there", async () => {
  go(`/p/${PROJECT}/rough-cut`);
  const pressed = vi.fn();
  show(<button type="button" onClick={pressed}>Approve all</button>);
  for (const what of [{ do: "snapshot" }, { do: "press", name: "approve-all" }, { do: "act", ref: "x", action: "press" }, { do: "price", shotIds: [] }] satisfies Ask[]) {
    expect(await ask(what)).toEqual({ isDone: false, says: STAYS });
  }
  expect(pressed).not.toHaveBeenCalled();
  expect(await ask({ do: "goTo", page: "/projects" })).toMatchObject({ isDone: true, map: { page: "/projects" } });
  expect(await ask({ do: "goTo", page: `/p/${PROJECT}` })).toEqual({ isDone: true, says: STAYS });
});
