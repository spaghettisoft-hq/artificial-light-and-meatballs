import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { DataOf } from "../protocol";
import { go } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import MemeRoom from "./MemeRoom";
import { keepWords } from "./words-draft";

type Person = DataOf<"character">;
const person = (name: string, more: Partial<Person> = {}): Person => ({ name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...more });
const at = (place: NonNullable<Person["sheet"]>[number]["place"], assetId: string) => ({ id: place, place, assetId, candidateIds: [] });
const picture = (name: string, more: object = {}) => ({ sha256: name.padEnd(64, "0"), name, mime: "image/png", bytes: 1, media: "image", width: 8, height: 8, rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more });

let store: Store;
beforeEach(() => {
  localStorage.clear();
  keepWords(PROJECT, "");
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
});
afterEach(() => {
  cleanup();
  store.close();
});

async function open(people: Record<string, Person>, files: Record<string, object>, project: Partial<DataOf<"project">> = {}): Promise<void> {
  const film = await openFilm([], { type: "meme", title: "Grass", ...project });
  ({ store } = film);
  const created = (kind: string, all: Record<string, object>) => Object.entries(all).map(([id, data]) => ({ op: "create" as const, kind, id, projectId: null, data: { ...data } }));
  const answer = await film.studio.write({ label: "Cast", ops: [...created("asset", files), ...created("character", people)] });
  expect(answer.status).toBe(200);
  await waitFor(() => expect(store.list("character")).toHaveLength(Object.keys(people).length));
  go(`/p/${PROJECT}/meme`);
  render(<StoreProvider store={store}><MemeRoom projectId={PROJECT} /></StoreProvider>);
}

/** As the director does it: the button, the tab with the cast, and somebody in it. */
async function pick(name: string, from = "From library or cast"): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: from }));
  const picker = await screen.findByLabelText("Choose a clip, a picture or somebody from the cast");
  await userEvent.click(within(picker).getByText("Cast"));
  await userEvent.click(await within(picker).findByText(name));
}
const inMeme = () => store.list("reference", PROJECT).map(({ data }) => [data.assetId, data.title]);

it("starts from the front of somebody in the cast, with the words he had typed", async () => {
  const gail = person("Gail", { sheet: [at("side", "side"), at("front", "front")], referenceAssetIds: ["came-with"] });
  await open({ gail }, { front: picture("front.png"), side: picture("side.png"), "came-with": picture("old.png") });
  await userEvent.type(screen.getByRole("textbox", { name: "What is funny" }), "she never blinks");
  await pick("Gail");
  await waitFor(() => expect(inMeme()).toEqual([["front", "Gail"]]));
  expect(store.get("project", PROJECT)?.data.idea).toBe("she never blinks");
  // The first round is about that picture, as with any file.
  await waitFor(() => expect(store.list("job", PROJECT).map(({ data }) => (data.input.context as { assetId?: string } | undefined)?.assetId)).toEqual(["front"]));
});

it("takes another drawing when the front can't be used, and never a photo", async () => {
  const bruno = person("Bruno", { sheet: [at("front", "blocked"), at("hands", "hands")], referenceAssetIds: ["photo", "drawn"] });
  await open({ bruno }, { blocked: picture("front.png", { rights: "blocked" }), hands: picture("hands.png"), photo: picture("me.png", { photoOfPerson: true }), drawn: picture("drawn.png") });
  await pick("Bruno");
  await waitFor(() => expect(inMeme()).toEqual([["drawn", "Bruno"]]));
});

it.each([
  ["Percy", person("Percy", { referenceAssetIds: ["photo"] }), "Percy has no drawing yet that a meme can use. Approve one on their page in the cast first."],
  ["Mo", person("Mo", { referenceAssetIds: ["drawn"], likeness: "blocked" }), "Mo is blocked, so they can’t be in a meme."],
])("says why it can't start from %s, and leaves the page as it is", async (name, who, why) => {
  await open({ who }, { photo: picture("me.png", { photoOfPerson: true }), drawn: picture("drawn.png") });
  await pick(name);
  await waitFor(() => expect(store.notice?.text).toBe(why));
  expect(inMeme()).toEqual([]);
  expect(screen.getByRole("textbox", { name: "What is funny" })).toBeTruthy();
});

const SECRET = { workspace: "private" } as const;
const hal = person("Hal", { sheet: [at("front", "secret")], referenceAssetIds: ["drawn"] });

it("takes a drawing every film may use when the front is private, and the front itself in a private meme", async () => {
  await open({ hal }, { secret: picture("front.png", SECRET), drawn: picture("drawn.png") });
  await pick("Hal");
  await waitFor(() => expect(inMeme()).toEqual([["drawn", "Hal"]]));
  cleanup();
  store.close();
  await open({ hal }, { secret: picture("front.png", SECRET), drawn: picture("drawn.png") }, SECRET);
  await pick("Hal");
  await waitFor(() => expect(inMeme()).toEqual([["secret", "Hal"]]));
});

it("says so when there are only private drawings", async () => {
  await open({ hal }, { secret: picture("front.png", SECRET), drawn: picture("drawn.png", SECRET) });
  await pick("Hal");
  await waitFor(() => expect(store.notice?.text).toBe("Hal has only Private drawings, and this meme isn’t Private, so it can’t use them."));
  expect(inMeme()).toEqual([]);
});

it("can have somebody from the cast once it has begun with words", async () => {
  const gail = person("Gail", { sheet: [at("front", "front")] });
  await open({ gail }, { front: picture("front.png") }, { idea: "He mows at 6:40" });
  expect(screen.queryByRole("textbox", { name: "What is funny" })).toBeNull();
  await pick("Gail", "Library or cast");
  await waitFor(() => expect(inMeme()).toEqual([["front", "Gail"]]));
  expect(store.get("project", PROJECT)?.data.idea).toBe("He mows at 6:40");
  // That picture gets a round of its own.
  await waitFor(() => expect(store.list("job", PROJECT).map(({ data }) => (data.input.context as { assetId?: string } | undefined)?.assetId)).toContain("front"));
});
