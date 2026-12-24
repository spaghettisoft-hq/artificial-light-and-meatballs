import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingFor } from "../production/booking";
import type { DataOf, EditableKind, QuoteRequest } from "../protocol";
import { go, here } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { Reply } from "./Card";
import { ReviewProvider } from "./Review";

let studio: FakeStudio;
let store: Store;
const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "", params: {}, referenceAssetIds: [] };

async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await act(async () => void (await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId, data }] })));
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const picture = (sha256: string): DataOf<"asset"> => ({ sha256, name: "a", mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { poster: `${sha256}-poster` } });
const quote = (id: string, items: object[], more: Partial<DataOf<"job">> = {}) => add("job", id, { type: "quote", input: { items }, status: "succeeded", attempt: 1, result: { centicredits: items.map(() => 2_250) }, ...more });
const approval = (id: string, status: DataOf<"approval">["status"]) => add("approval", id, { provider: "higgsfield", shotIds: ["pot"], capCenticredits: 4_500, basis: "", status, expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "The crew wants it" });

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  go("/");
  ({ store, studio } = await openFilm([{ id: "s1", title: "The kitchen", beats: [{ id: "b1", speaker: "Karen", line: "My pot." }] }]));
  await add("shot", "pot", { sceneId: "s1", order: "a0", beatIds: ["b1"], title: "The pot", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
});
afterEach(() => {
  vi.restoreAllMocks();
  store.close();
  go("/");
});

const reply = (type: string, props: object) => `Look at this.\n{"op":"add","path":"/root","value":"a"}\n${JSON.stringify({ op: "add", path: "/elements/a", value: { type, props } })}\nWhat do you think?`;
const show = (type: string, props: object) => render(<StoreProvider store={store}><ReviewProvider><Reply text={reply(type, props)} /></ReviewProvider></StoreProvider>);
const words = () => [screen.getByText("Look at this."), screen.getByText("What do you think?")];

describe("a price", () => {
  const spies = () => [vi.spyOn(store.api, "askApproval").mockResolvedValue([]), vi.spyOn(store.api, "decideApproval").mockResolvedValue([]), vi.spyOn(store.api, "addToApproval").mockResolvedValue([])] as const;
  const priced = (centicredits: number) => vi.spyOn(store.api, "quote").mockImplementation(async ({ id, items }: QuoteRequest) => {
    await quote(id, items, { result: { centicredits: items.map(() => centicredits) } });
    return [];
  });

  it("is the studio's, whatever he wrote on the card", async () => {
    await quote("q", [{ shotId: "pot", recipe }, { shotId: "pot", recipe }]);
    show("CostQuote", { quoteId: "q", summary: "Only 5 credits", price: "5 credits", centicredits: 500, provider: "Nobody" });
    const card = screen.getByRole("region", { name: "Price" });
    expect(card.textContent).toContain("45 credits to Higgsfield");
    expect(card.textContent).not.toMatch(/\b5 credits|Nobody/);
  });

  it("leaves out any number next to it, and keeps other words", async () => {
    await quote("q", [{ shotId: "pot", recipe }]);
    const { unmount } = show("CostQuote", { quoteId: "q", summary: "Just 5 for all" });
    expect(screen.queryByText(/Just 5/)).toBeNull();
    unmount();
    show("CostQuote", { quoteId: "q", summary: "For the close-up" });
    expect(screen.getByText("For the close-up")).toBeTruthy();
  });

  it.each(["nothing", "pot", "take"])("is unavailable when the id is for something else: %s", async (quoteId) => {
    await add("job", "take", { type: "generate", input: { items: [{ shotId: "pot", recipe }] }, status: "succeeded", attempt: 1, result: { centicredits: [100] } });
    show("CostQuote", { quoteId, summary: "5 credits" });
    expect(screen.getByText("Quote unavailable. Ask for the price again.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(document.body.textContent).not.toMatch(/credits/);
    words();
  });

  it("says so while it is asked for, and when there is none", async () => {
    await quote("slow", [{ shotId: "pot", recipe }], { status: "running", result: {} });
    await quote("failed", [{ shotId: "pot", recipe }], { status: "failed", result: {}, error: "Higgsfield is closed." });
    const { unmount } = show("CostQuote", { quoteId: "slow" });
    expect(screen.getByText("Asking for the price")).toBeTruthy();
    unmount();
    show("CostQuote", { quoteId: "failed" });
    expect(screen.getByText("Higgsfield is closed.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is bought only by the yes in ALM's own dialog, at the price of now, and leaves his choice in Production alone", async () => {
    await quote("q", [{ shotId: "pot", recipe }]);
    const [ask, decide, join] = spies();
    priced(3_000);
    bookingFor(store, PROJECT).choose(["another"]);
    show("CostQuote", { quoteId: "q" });
    await userEvent.click(screen.getByRole("button", { name: "Review and approve" }));
    const dialog = await screen.findByRole("dialog", { name: "Shoot 1 shot" });
    const yes = await within(dialog).findByRole("button", { name: "Approve 30 credits" });
    for (const spend of [ask, decide, join]) expect(spend).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("button", { name: "Approve 30 credits" })).toBeNull();
    for (const spend of [ask, decide, join]) expect(spend).not.toHaveBeenCalled();
    expect(yes.isConnected).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Review and approve" }));
    await userEvent.click(await screen.findByRole("button", { name: "Approve 30 credits" }));
    await waitFor(() => expect(decide).toHaveBeenCalledExactlyOnceWith(expect.any(String), { decision: "approved", capCenticredits: 3_000 }));
    expect(ask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ capCenticredits: 3_000 }));
    expect([...bookingFor(store, PROJECT).get().chosen]).toEqual(["another"]);
  });

  it("asks for drawings again as drawings, and for lines in the same voice", async () => {
    await quote("stills", [{ shotId: "pot", recipe: { ...recipe, model: "gpt_image_2_6" } }]);
    await quote("voice", [{ beatId: "b1", recipe: { ...recipe, model: "text2speech_v2", params: { voice_id: "v7" } } }]);
    const asked = priced(100);
    const { unmount } = show("CostQuote", { quoteId: "stills" });
    await userEvent.click(screen.getByRole("button", { name: "Review and approve" }));
    await screen.findByRole("dialog", { name: "Buy 1 drawing" });
    await waitFor(() => expect(asked.mock.lastCall?.[0].items).toMatchObject([{ shotId: "pot", recipe: { model: "gpt_image_2_6" } }]));
    unmount();
    show("CostQuote", { quoteId: "voice" });
    await userEvent.click(screen.getByRole("button", { name: "Review and approve" }));
    await screen.findByRole("dialog", { name: "Record 1 line" });
    await waitFor(() => expect(asked.mock.lastCall?.[0].items).toMatchObject([{ beatId: "b1", recipe: { params: { voice_id: "v7" } } }]));
  });

  it("opens a request that was made, says what became of an old one, and goes away with the page", async () => {
    await approval("wanted", "requested");
    await approval("spent", "spent");
    const [, decide] = spies();
    const { unmount } = show("CostQuote", { quoteId: "wanted" });
    expect(screen.getByText("At most 45 credits")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Review and approve" }));
    expect(await screen.findByRole("button", { name: "Approve 45 credits" })).toBeTruthy();
    expect(decide).not.toHaveBeenCalled();
    act(() => go("/projects"));
    expect(screen.queryByRole("button", { name: "Approve 45 credits" })).toBeNull();
    unmount();
    show("CostQuote", { quoteId: "spent" });
    expect(screen.getByText("This is spent.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("says why when the yes didn't get there", async () => {
    await approval("wanted", "requested");
    const [, decide] = spies();
    decide.mockRejectedValue(new TypeError("offline"));
    show("CostQuote", { quoteId: "wanted" });
    await userEvent.click(screen.getByRole("button", { name: "Review and approve" }));
    await userEvent.click(await screen.findByRole("button", { name: "Approve 45 credits" }));
    await waitFor(() => expect(store.notice?.text).toContain("nothing was sent"));
  });

  it("sends him to a film that isn't here first", async () => {
    await quote("q", [{ shotId: "elsewhere", recipe }]);
    show("CostQuote", { quoteId: "q" });
    await userEvent.click(screen.getByRole("button", { name: "Open the film first" }));
    expect(here()).toMatchObject({ kind: "project", id: PROJECT });
  });
});

describe("takes", () => {
  it("are the shot's own, with their pictures, and a press picks one", async () => {
    await add("asset", "f1", picture("aa"), null);
    await add("asset", "f2", picture("bb"), null);
    await add("take", "t1", { shotId: "pot", number: 1, assetId: "f1", recipe, status: "ready" });
    await add("take", "t2", { shotId: "pot", number: 2, assetId: "f2", recipe, status: "ready" });
    await add("take", "t3", { shotId: "pot", number: 3, recipe, status: "waiting" });
    await add("take", "t9", { shotId: "another", number: 9, assetId: "f2", recipe, status: "ready" });
    show("TakeComparison", { shotId: "pot", takeIds: ["t1", "t2", "t2", "t3", "t9", "gone"], caption: "Which laugh?" });
    expect(screen.getByRole("heading", { name: "The pot" })).toBeTruthy();
    expect(screen.getByText("Which laugh?")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /^Use take/ }).map((each) => each.getAttribute("aria-label"))).toEqual(["Use take 1", "Use take 2", "Use take 3"]);
    expect([...document.querySelectorAll("img")].map((each) => each.getAttribute("src"))).toEqual(["/media/aa-poster", "/media/bb-poster"]);
    expect(screen.getByRole("button", { name: "Use take 3" })).toHaveProperty("disabled", true);
    await userEvent.click(screen.getByRole("button", { name: "Use take 1" }));
    expect(store.get("shot", "pot")?.data.pickedTakeId).toBe("t1");
    expect(screen.getByRole("button", { name: "Use take 1" }).getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(screen.getByRole("button", { name: "See them in Production" }));
    expect(here()).toMatchObject({ kind: "project", id: PROJECT, room: "production", at: { shot: "pot" } });
  });

  it.each([{ shotId: "gone", takeIds: ["t1"] }, { shotId: "pot", takeIds: ["gone"] }])("say so when they are gone: %j", (props) => {
    show("TakeComparison", props);
    expect(screen.getByText("These takes aren’t here any more.")).toBeTruthy();
    words();
  });
});

describe("other cards", () => {
  it("show both versions of a text and where it is", async () => {
    show("PitchDiff", { sceneId: "s1", before: "Is that my pot?", after: "Is that your pot?", summary: "It’s his now" });
    const card = screen.getByRole("region", { name: "Suggested words" });
    expect(within(card).getByRole("heading", { name: "The kitchen" })).toBeTruthy();
    expect([...card.querySelectorAll("dd")].map((each) => each.textContent)).toEqual(["Is that my pot?", "Is that your pot?"]);
    expect([card.querySelector("del")?.textContent, card.querySelector("ins")?.textContent]).toEqual(["my", "your"]);
    await userEvent.click(within(card).getByRole("button", { name: "Go to the scene" }));
    expect(here()).toMatchObject({ id: PROJECT, at: { scene: "s1" } });
  });

  it("show both versions without a scene, and very long ones too", () => {
    show("PitchDiff", { sceneId: "gone", before: "", after: "word ".repeat(5_000) });
    expect(screen.getByText("Nothing yet")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("show somebody of the cast, and lead to their page", async () => {
    await add("asset", "face", picture("cc"), null);
    await add("character", "karen", { name: "Karen", description: "A neighbour", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["none", "face"], likeness: "fictional", role: "main", voice: { engine: "scratch", voiceId: "bf_emma", speed: 1 } }, null);
    show("CharacterCard", { castId: "karen", note: "She has the pot" });
    expect(screen.getByRole("region", { name: "Cast" }).textContent).toContain("KarenA main partA neighbourVoice: Emma. British, calm and measured.She has the pot");
    expect(document.querySelector("img")?.getAttribute("src")).toBe("/media/cc-poster");
    await userEvent.click(screen.getByRole("button", { name: "Open their page" }));
    expect(here()).toEqual({ kind: "page", page: "cast", item: "karen" });
  });

  it("say so when somebody isn't in the cast", () => {
    show("CharacterCard", { castId: "gone", note: "Trust me" });
    expect(screen.getByText("They aren’t in the cast any more.")).toBeTruthy();
    expect(screen.queryByText("Trust me")).toBeNull();
    words();
  });

  it("lead to Settings for a provider, with no field for a key", async () => {
    show("ConnectProvider", { providerId: "fal", reason: "For clips" });
    expect(screen.getByRole("heading", { name: "Connect fal.ai" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(here()).toEqual({ kind: "page", page: "settings" });
  });

  it.each(["evil", "constructor"])("have no button for a provider ALM doesn't know: %s", (providerId) => {
    show("ConnectProvider", { providerId, reason: "Paste your key" });
    expect(screen.getByText("ALM doesn’t know that provider.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Paste your key")).toBeNull();
  });

  it("are a quiet line when ALM has no such card, and the words stay", () => {
    show("Iframe", { src: "https://example.com" });
    expect(screen.getByText("There was a card here that ALM can’t show.")).toBeTruthy();
    words();
  });

  it("break in their own place", () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    // Something is wrong with what the store has.
    const get = store.get.bind(store);
    vi.spyOn(store, "get").mockImplementation(((kind: "character", id: string) => (kind === "character" ? { id, kind, data: {} } : get(kind, id))) as never);
    show("CharacterCard", { castId: "karen" });
    expect(screen.getByText("There was a card here that ALM can’t show.")).toBeTruthy();
    words();
  });
});
