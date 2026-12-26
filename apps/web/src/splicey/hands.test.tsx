import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useDropTarget } from "../media";
import { Booking } from "../production/booking";
import type { DataOf } from "../protocol";
import type { Ask, AskAnswer } from "../protocol/splicey";
import { registerCommands } from "../shell/commands";
import { DraftText } from "../shell/DraftText";
import { EditableText } from "../shell/EditableText";
import { go } from "../shell/router";
import { RequestError, type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { does, is } from "../ui/is";
import { pressingNow } from "../ui/pressing";
import { Hands, type Told } from "./hands";

let store: Store;
let studio: FakeStudio;
let hands: Hands;
let told: Told;
let take: ReturnType<typeof vi.spyOn>;
const answers: AskAnswer[] = [];
const did: string[][] = [];
const points: (string | undefined)[] = [];
let asks = 0;

beforeEach(async () => {
  ({ store, studio } = await openFilm([{ id: "s1", title: "The couch", action: "Gail waves." }]));
  go(`/p/${PROJECT}/rough-cut`);
  told = { words: "Do it.", known: { map: undefined, replies: [] } };
  for (const all of [answers, did, points]) all.length = 0;
  take = vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(answer));
  hands = new Hands(store, { page: "me", told: () => told, point: (name) => points.push(name), did: (_, changeIds) => did.push([...changeIds]) });
  // Everything is on the screen, since there is no layout here.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
});
afterEach(() => {
  hands.close();
  cleanup();
  vi.restoreAllMocks();
  store.close();
  go("/");
});

const show = (page: React.ReactNode) => render(<StoreProvider store={store}>{page}</StoreProvider>);
const event = (ask: Ask, more: { page?: string; id?: string } = {}) => ({ id: `ask-${(asks += 1)}`, jobId: "job", page: "me", ask, ...more });
/** Asks, and waits for the answer. */
async function ask(what: Ask): Promise<AskAnswer> {
  const { length } = answers;
  act(() => store.asks.hear(event(what)));
  await waitFor(() => expect(answers.length).toBe(length + 1));
  return answers[length]!;
}

it("presses a button once, shows it first, and sends what is on the screen then", async () => {
  const pressed = vi.fn(() => store.change("Say yes", (tx) => tx.patch("scene", "s1", { status: "approved" })));
  show(<article {...is("scene", "s1")}><button type="button" onClick={pressed}>Approve all</button></article>);
  const once = event({ do: "press", name: "scene1-approve-all" });
  act(() => store.asks.hear(once));
  // It comes again after a reconnect.
  act(() => store.asks.hear(once));
  await waitFor(() => expect(answers).toHaveLength(1));
  expect(answers[0]).toMatchObject({ isDone: true, says: "Pressed “Approve all”." });
  expect(answers[0]?.map?.things.find(({ name }) => name === "scene1")?.state).toBe("approved");
  expect(pressed).toHaveBeenCalledTimes(1);
  expect(points).toEqual(["scene1-approve-all", undefined]);
  expect(did).toEqual([[store.steps.at(-1)?.changeId]]);
});

it("does nothing for another page, or when it is too late", async () => {
  const pressed = vi.fn();
  show(<button type="button" onClick={pressed}>Go</button>);
  act(() => store.asks.hear(event({ do: "press", name: "go" }, { page: "the phone" })));
  expect(take).not.toHaveBeenCalled();
  take.mockRejectedValueOnce(new RequestError(409, "Too late."));
  act(() => store.asks.hear(event({ do: "press", name: "go" })));
  await waitFor(() => expect(take).toHaveBeenCalledTimes(1));
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(pressed).not.toHaveBeenCalled();
  expect(answers).toEqual([]);
});

it("presses what costs only by the rule, and passes on the limit and the words", async () => {
  const pressed = vi.fn(() => pressingNow());
  const page = (cost: number | "unknown") => <><button type="button" {...does("Sends 4 shots off", { cost })} onClick={pressed}>Shoot</button><button type="button" onClick={pressed}>Look</button></>;
  const { rerender } = show(page(3100));
  expect(await ask({ do: "press", name: "shoot", centicredits: 3100 })).toMatchObject({ isDone: false, centicredits: 3100 });
  told = { words: "Yes, 31 is fine.", known: { map: undefined, replies: ["It is 31 credits."] } };
  // It went up while he said it.
  rerender(<StoreProvider store={store}>{page(4000)}</StoreProvider>);
  expect(await ask({ do: "press", name: "shoot", centicredits: 3100 })).toMatchObject({ isDone: false, centicredits: 4000 });
  rerender(<StoreProvider store={store}>{page("unknown")}</StoreProvider>);
  expect(await ask({ do: "press", name: "shoot", centicredits: 3100 })).toMatchObject({ isDone: false });
  expect(pressed).not.toHaveBeenCalled();
  rerender(<StoreProvider store={store}>{page(3100)}</StoreProvider>);
  expect(await ask({ do: "press", name: "shoot", centicredits: 3100 })).toMatchObject({ isDone: true });
  expect(pressed).toHaveLastReturnedWith({ limit: 3100, words: "Yes, 31 is fine." });
  await ask({ do: "press", name: "look" });
  expect(pressed).toHaveLastReturnedWith({ limit: 0, words: "Yes, 31 is fine." });
  // With his own finger there is no limit but what he sees.
  screen.getByRole("button", { name: "Shoot" }).click();
  expect(pressed).toHaveLastReturnedWith(undefined);
});

it("says why it can't press something", async () => {
  show(<><button type="button" disabled>Wait</button><button type="button" {...does("Locks it for good", { isFinal: true })}>Lock</button></>);
  expect((await ask({ do: "press", name: "gone" })).says).toContain("There is no “gone”");
  expect((await ask({ do: "press", name: "wait" })).says).toContain("can’t be pressed now");
  expect((await ask({ do: "press", name: "lock" })).says).toContain("Only the director");
});

it("brings something in view that is further down, and presses it only the next time", async () => {
  const pressed = vi.fn();
  show(<div style={{ overflowY: "auto" }} data-testid="list"><article {...is("scene", "s1")}><button type="button" onClick={pressed}>Choose</button></article></div>);
  const list = screen.getByTestId("list");
  Object.defineProperties(list, { scrollHeight: { value: 900 }, clientHeight: { value: 50 } });
  const scene = list.querySelector("article")!;
  let isThere = false;
  vi.mocked(Element.prototype.getBoundingClientRect).mockImplementation(function (this: Element) { return scene.contains(this) && !isThere ? new DOMRect(0, 5000, 50, 50) : new DOMRect(0, 0, 50, 50); });
  scene.scrollIntoView = () => void (isThere = true);
  const first = await ask({ do: "press", name: "scene1" });
  expect(first).toMatchObject({ isDone: true, says: expect.stringContaining("is on the screen now. Nothing else was pressed.") });
  expect(first.map?.things.map(({ name }) => name)).toContain("scene1-choose");
  expect(pressed).not.toHaveBeenCalled();
  expect(await ask({ do: "press", name: "scene1-choose" })).toMatchObject({ isDone: true });
  expect(pressed).toHaveBeenCalledTimes(1);
});

it("runs a command that has no button, and never one that costs", async () => {
  const run = vi.fn();
  const stop = registerCommands([{ id: "history", title: "History of this scene", group: "Scenes", run }, { id: "another", title: "Another take", group: "Shots", spends: true, run }]);
  expect(await ask({ do: "press", name: "do-history-of-this-scene" })).toMatchObject({ isDone: true });
  expect(await ask({ do: "press", name: "do-another-take", centicredits: 1000 })).toMatchObject({ isDone: false });
  expect(run).toHaveBeenCalledTimes(1);
  stop();
});

it("writes into a field, but never where the director's caret is", async () => {
  show(<EditableText kind="scene" id="s1" field="action" label="Scene action" />);
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Scene action" });
  field.focus();
  expect(await ask({ do: "press", name: "action", text: "Gail bows." })).toMatchObject({ isDone: false });
  expect(field.value).toBe("Gail waves.");
  field.blur();
  expect(await ask({ do: "press", name: "action", text: "Gail bows." })).toMatchObject({ isDone: true });
  expect(store.get("scene", "s1")?.data.action).toBe("Gail bows.");
  expect(did.at(-1)).toHaveLength(1);
});

it("writes into a field that saves when he leaves it, and one that adds to a list", async () => {
  const [finished, added] = [vi.fn(), vi.fn()];
  show(<><DraftText name="height" label="Height" value="150 cm" onFinish={finished} /><DraftText name="tag" label="Add a tagline" value="" adds onFinish={added} /></>);
  expect(await ask({ do: "press", name: "height", text: "168 cm" })).toMatchObject({ isDone: true });
  expect(finished).toHaveBeenCalledWith("168 cm");
  await ask({ do: "press", name: "add-a-tagline", text: "Talk to your Grandma." });
  expect(added).toHaveBeenCalledWith("Talk to your Grandma.");
});

it("does not take the director's own words for its own", async () => {
  const pressed = vi.fn();
  show(<><EditableText kind="scene" id="s1" field="action" label="Scene action" /><button type="button" onClick={pressed}>Go</button></>);
  const waiting = ask({ do: "press", name: "go" });
  await waitFor(() => expect(pressed).toHaveBeenCalled());
  act(() => void store.edit("scene", "s1", "action", "Gail sits.", "Gail waves."));
  await waiting;
  expect(did).toEqual([[]]);
});

/** Somebody in the cast, who is in this film. */
function cast(more: Partial<DataOf<"character">> = {}): string {
  const data: DataOf<"character"> = { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...more };
  let id = "";
  store.change("Cast", (tx) => {
    id = tx.create("character", { projectId: null, data });
    tx.patch("project", PROJECT, { casting: [{ role: "Gail", characterId: id }] });
  });
  return id;
}
const picture = async () => {
  const data = { sha256: "p", name: "p.png", mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} };
  await studio.write({ label: "Upload", ops: [{ op: "create", kind: "asset", id: "photo", projectId: null, data }] });
  await waitFor(() => expect(store.get("asset", "photo")).toBeTruthy());
};

it("drops pictures on what takes them", async () => {
  const dropped = vi.fn();
  const id = cast();
  function Sheet() {
    const { target } = useDropTarget(dropped);
    return <><figure {...target} {...is("place", id, "front/")} /><article {...is("scene", "s1")} /></>;
  }
  // jsdom has neither.
  class Transfer { data = new Map<string, string>(); files = []; effectAllowed = ""; dropEffect = ""; get types() { return [...this.data.keys()]; } setData(type: string, text: string) { this.data.set(type, text); } getData(type: string) { return this.data.get(type) ?? ""; } }
  vi.stubGlobal("DataTransfer", Transfer);
  vi.stubGlobal("DragEvent", class extends MouseEvent { dataTransfer: Transfer; constructor(type: string, { dataTransfer, ...init }: MouseEventInit & { dataTransfer: Transfer }) { super(type, init); this.dataTransfer = dataTransfer; } });
  show(<Sheet />);
  expect(await ask({ do: "press", name: "front", pictures: ["photo"] })).toMatchObject({ isDone: false, says: expect.stringContaining("isn’t in the studio") });
  await picture();
  expect(await ask({ do: "press", name: "scene1", pictures: ["photo"] })).toMatchObject({ isDone: false, says: expect.stringContaining("takes no pictures") });
  expect(dropped).not.toHaveBeenCalled();
  expect(await ask({ do: "press", name: "front", pictures: ["photo"] })).toMatchObject({ isDone: true });
  expect(dropped).toHaveBeenCalledWith({ files: [], carried: { kind: "asset", ids: ["photo"] } });
  vi.unstubAllGlobals();
});

it("has somebody made again from a photo and from words, but nobody who is blocked", async () => {
  show(<p>Here</p>);
  const id = cast();
  await picture();
  expect(await ask({ do: "again", characterId: id, change: "Older.", pictures: ["photo"] })).toMatchObject({ isDone: true, says: expect.stringContaining("New versions of Gail") });
  const made = () => [...studio.entities.values()].flatMap((each) => (each.kind === "job" && each.data.type === "mockup" ? [each.data.input] : []));
  await waitFor(() => expect(made()).toMatchObject([{ characterId: id, count: 3, change: expect.stringContaining("Older."), note: { pictures: [{ assetId: "photo" }] } }]));
  expect(store.get("character", id)?.data.referenceAssetIds).toEqual(["photo"]);
  // The studio says no, and nobody promises sketches.
  const other = cast({ name: "Dana" });
  vi.spyOn(store.api, "createJob").mockRejectedValueOnce(new RequestError(422, "This face is waiting for a signature."));
  const refused = await ask({ do: "again", characterId: other });
  expect(refused).toMatchObject({ isDone: false });
  expect(refused.says).toContain("no new versions of Dana");
  expect(refused.says).toContain("This face is waiting for a signature.");
  // One of the first is on its way.
  act(() => void store.change("Cast", (tx) => tx.patch("project", PROJECT, { casting: [{ role: "Gail", characterId: id }] })));
  expect(await ask({ do: "again", characterId: id })).toMatchObject({ isDone: false });
  act(() => void store.change("Block", (tx) => tx.patch("character", id, { likeness: "blocked" })));
  expect(await ask({ do: "again", characterId: id })).toMatchObject({ isDone: false, says: expect.stringContaining("blocked") });
});

it("says what shots would cost", async () => {
  show(<p>Here</p>);
  vi.spyOn(Booking.prototype, "askPrice").mockResolvedValueOnce({ price: { provider: "higgsfield", total: 1875 } }).mockResolvedValueOnce({ price: { provider: "fal", total: 1875 } }).mockResolvedValueOnce({ why: "No price for this one." });
  let shot = "";
  store.change("Shoot", (tx) => (shot = tx.create("shot", { projectId: PROJECT, data: { sceneId: "s1", order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 24 } })));
  expect(await ask({ do: "price", shotIds: [shot] })).toEqual({ isDone: true, says: "That shot would cost 18.75 credits. Nothing is bought.", centicredits: 1875 });
  expect(await ask({ do: "price", shotIds: [shot] })).toEqual({ isDone: true, says: "That shot would cost $18.75. Nothing is bought.", centicredits: 1875, unit: "usd" });
  expect(await ask({ do: "price", shotIds: [shot] })).toEqual({ isDone: false, says: "No price for this one." });
  expect(await ask({ do: "price", shotIds: ["elsewhere"] })).toMatchObject({ isDone: false });
});

it("goes to a page of ALM, and nowhere else", async () => {
  show(<p>Here</p>);
  expect(await ask({ do: "goTo", page: "//elsewhere.test" })).toMatchObject({ isDone: false });
  expect(await ask({ do: "goTo", page: "https://elsewhere.test" })).toMatchObject({ isDone: false });
  const answer = await ask({ do: "goTo", page: "/projects" });
  expect(answer).toMatchObject({ isDone: true, map: { page: "/projects" } });
});

it("answers again when the first one didn't get there, and never does it twice", async () => {
  const pressed = vi.fn();
  show(<button type="button" onClick={pressed}>Go</button>);
  vi.mocked(store.api.answerAsk).mockRejectedValueOnce(new TypeError("offline"));
  expect(await ask({ do: "press", name: "go" })).toMatchObject({ isDone: true });
  expect(pressed).toHaveBeenCalledTimes(1);
});
