import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookingFor } from "../production/booking";
import { quoteItems } from "../production/locked";
import { isStandIn } from "../production/stand-in";
import type { Author, DataOf, Kind } from "../protocol";
import { canonicalId, PROVIDERS } from "../protocol/providers";
import type { ModelStanding } from "../protocol/settings";
import type { QuoteRequest } from "../protocol/wire";
import { connectStepsOf } from "../settings/connect";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { pressAs } from "../ui/pressing";
import { factsOf } from "./flow";
import { Iterate } from "./steps/Iterate";
import { Shoot } from "./steps/Shoot";
import { Writer } from "./steps/Writer";
import { startWriting, writingOf } from "./writing";

let store: Store;
let studio: FakeStudio;
let reload: () => Promise<Store>;
const WORKER: Author = { type: "agent", name: "The writers" };
const onNext = vi.fn();
const picture = (name: string): DataOf<"asset"> => ({ sha256: name, name, mime: "image/webp", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} });

async function add<K extends Kind>(kind: K, id: string, data: DataOf<K>, projectId: string | null = PROJECT): Promise<void> {
  await act(async () => void (await studio.write({ label: "Work", ops: [{ op: "create", kind, id, projectId, data }] }, WORKER)));
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
async function patch(id: string, fields: Record<string, unknown>): Promise<void> {
  await act(async () => void (await studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: fields }] }, WORKER)));
}
const ready = (...vendors: string[]) => act(() => void studio.set({}, { models: vendors.map((vendor): ModelStanding => ({ vendor, model: vendor === "higgsfield" ? "" : `${canonicalId(vendor)}-1`, state: "ready" })) }));
const show = (step: React.ReactNode) => render(<StoreProvider store={store}>{step}</StoreProvider>);
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const jobs = (type: string) => [...studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === type ? [one] : []));

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  localStorage.clear();
  onNext.mockClear();
  ({ store, studio, reload } = await openFilm([{ id: "s1", frameAssetId: "cat", beats: [{ id: "b1", line: "Nobody touched it.", advance: { type: "frames", frames: 72 } }] }]));
  await add("asset", "cat", picture("cat.webp"), null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.close();
});

describe("connecting somebody", () => {
  it("asks for what each entry in the registry needs, and names nobody by itself", () => {
    for (const info of PROVIDERS.values()) {
      const kinds = connectStepsOf(info).map(({ kind }) => kind);
      expect(kinds[0], info.id).toBe({ cli: "signIn", inAppLogin: "signIn", apiKey: "key", none: "run" }[info.auth.kind]);
      expect(kinds.includes("cap"), info.id).toBe(info.billing === "metered");
    }
    const source = readFileSync(join(process.cwd(), "src/onboarding/ConnectCard.tsx"), "utf8");
    for (const { id, label } of PROVIDERS.values()) for (const name of [id, label]) expect(source).not.toMatch(new RegExp(`\\b${name.replace(".", "\\.")}\\b`, "i"));
  });

  it("takes a key and then a cap before the first question, and leaves both to the director", async () => {
    await ready();
    show(<Writer projectId={PROJECT} onNext={onNext} />);
    expect(button("Write two scenes").disabled).toBe(true);
    await userEvent.click(screen.getByRole("radio", { name: "OpenAI API" }));
    const card = within(screen.getByRole("region", { name: "Connect OpenAI API" }));
    await card.findByRole("button", { name: "Set the cap for OpenAI API" });
    for (const each of [...card.getAllByRole("button"), card.getByLabelText("API key for OpenAI API"), card.getByLabelText("Monthly cap for OpenAI API")]) expect(each.dataset).toHaveProperty("final");
    await userEvent.type(card.getByLabelText("API key for OpenAI API"), "sk-made-up{Enter}");
    await waitFor(() => expect(studio.keys.get("openai")).toBe("sk-made-up"));
    expect(button("Have OpenAI API write them").disabled).toBe(true);
    await userEvent.type(card.getByLabelText("Monthly cap for OpenAI API"), "5{Enter}");
    await waitFor(() => expect(button("Have OpenAI API write them").disabled).toBe(false));
    expect(button("Have OpenAI API write them").dataset).toHaveProperty("final");
    expect(jobs("write")).toEqual([]);
    // One whose month is used up is asked nothing more.
    act(() => void studio.setCap("openai", 500, { spentHundredths: 500 }));
    await waitFor(() => expect(button("Have OpenAI API write them").disabled).toBe(true));
  });
});

describe("the writers", () => {
  it("offers whoever is ready first, says what they get, and sends nothing before the press", async () => {
    await ready("openai", "ollama");
    show(<Writer projectId={PROJECT} onNext={onNext} />);
    const groups = () => screen.getAllByRole("group").flatMap((each) => each.querySelector(":scope > legend")?.textContent ?? []);
    await waitFor(() => expect(groups()).toEqual(["Ready on this computer", "With a sign-in", "With an API key", "A model on this computer"]));
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "GPT" }).checked).toBe(true);
    expect(screen.getByText(/GPT gets the words of this film/).textContent).toMatch(/Your picture stays on this computer.*draws a picture for each new scene/);
    await userEvent.keyboard("{Enter}");
    await settled(store);
    expect(studio.requests.filter((each) => /^(POST|PATCH|PUT)/.test(each))).toEqual([]);

    await userEvent.click(button("Have GPT write them"));
    await waitFor(() => expect(jobs("write")).toHaveLength(1));
    expect(jobs("write")[0]?.data.input).toEqual({ from: "film", add: 2, writer: "openai", run: expect.stringMatching(/^[\da-f]{8}-[\da-f]{4}-8[\da-f]{3}-/) });
    // Whoever is ready stays a writer too, and the ones nobody can reach go.
    expect(studio.settings.settings).toMatchObject({ editor: "openai", writers: ["openai"] });
    expect(studio.requests.indexOf("PATCH /api/settings")).toBeLessThan(studio.requests.indexOf("POST /api/jobs"));
    expect(await screen.findByText("Waiting for its turn")).toBeTruthy();
  });

  it("has Gemini draw what Gemini writes, because the page says so", async () => {
    await ready("openai", "google");
    show(<Writer projectId={PROJECT} onNext={onNext} />);
    await userEvent.click(await screen.findByRole("radio", { name: "Gemini" }));
    expect(screen.getByText(/Gemini gets the words of this film/).textContent).toMatch(/It also draws a picture for each new scene/);
    await userEvent.click(button("Have Gemini write them"));
    await waitFor(() => expect(jobs("write")).toHaveLength(1));
    expect(studio.settings.settings).toMatchObject({ editor: "google", imagesBy: "google" });
    expect(studio.requests.indexOf("PATCH /api/settings")).toBeLessThan(studio.requests.indexOf("POST /api/jobs"));
  });

  it("goes on with the one that is under way after a reload, and two windows ask for one", async () => {
    await ready("anthropic");
    const other = await reload();
    await vi.waitFor(() => expect(other.settings.models).toHaveLength(1));
    await vi.waitFor(() => expect(other.hasProject(PROJECT)).toBe(true));
    await Promise.all([startWriting(store, PROJECT, "anthropic"), startWriting(other, PROJECT, "anthropic")]);
    await vi.waitFor(() => expect(jobs("write")).toHaveLength(1));
    const [first] = jobs("write");
    other.close();
    store.close();
    store = await reload();
    await vi.waitFor(() => expect(writingOf(store, PROJECT)?.id).toBe(first?.id));
    show(<Writer projectId={PROJECT} onNext={onNext} />);
    expect(screen.queryByRole("button", { name: /write them$/ })?.textContent).toBe("I’ll write them");
    await startWriting(store, PROJECT, "anthropic");
    expect(jobs("write")).toHaveLength(1);

    // It says why it ended, and then another try is a job of its own.
    await patch(first?.id ?? "", { status: "failed", error: "OpenAI API has $0.01 left this month." });
    expect((await screen.findByText("OpenAI API has $0.01 left this month.")).getAttribute("role")).toBe("status");
    await userEvent.click(button("Have Claude write them"));
    await waitFor(() => expect(jobs("write")).toHaveLength(2));
    expect(writingOf(store, PROJECT)?.id).not.toBe(first?.id);
    expect((writingOf(store, PROJECT)?.id ?? "") > (first?.id ?? "")).toBe(true);
  });

  it("keeps whoever was asked in sight when it didn't work out, also behind “Somebody else” and after Settings changed", async () => {
    await ready("anthropic");
    await add("job", "first", { type: "write", input: { from: "film", add: 2, writer: "openai-api" }, status: "failed", attempt: 1, error: "OpenAI API has $0.01 left this month." });
    act(() => void studio.set({ editor: "google" }));
    show(<Writer projectId={PROJECT} onNext={onNext} />);
    expect(screen.getByText("OpenAI API has $0.01 left this month.")).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "OpenAI API" }).checked).toBe(true);
    const others = () => screen.getByText<HTMLElement>("Somebody else").closest("details")?.open;
    expect(others()).toBe(true);
    await userEvent.click(screen.getByRole("radio", { name: "Claude" }));
    expect(others()).toBe(false);
  });

  it("can be passed over, and asks nobody then", async () => {
    show(<Writer projectId={PROJECT} onNext={onNext} />);
    await userEvent.click(button("I’ll write them"));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(jobs("write")).toEqual([]);
  });
});

describe("the rough cut", () => {
  const second = async () => {
    await add("scene", "s2", { order: "a1", title: "The denial", status: "open", action: "The cat looks away.", sound: "", frameAssetId: "cat" });
    await add("beat", "b2", { sceneId: "s2", order: "a0", line: "I was asleep.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], move: { from: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }, to: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 } } });
  };

  it("says which pictures only stand in, and has them drawn by somebody who can", async () => {
    await second();
    show(<Iterate projectId={PROJECT} onNext={onNext} onFinish={() => undefined} />);
    expect(screen.getAllByText("Stand-in")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: /^Draw it/ })).toBeNull();
    await ready("anthropic");
    expect(screen.queryByRole("button", { name: /^Draw it/ })).toBeNull();
    await ready("anthropic", "openai");
    await userEvent.click(await screen.findByRole("button", { name: "Draw it with GPT" }));
    await waitFor(() => expect(jobs("draw")).toHaveLength(1));
    // Its own framing doesn't stay for the drawing, and until that is here the picture does.
    expect(studio.entities.get("b2")?.data).not.toHaveProperty("move");
    expect(studio.entities.get("s2")?.data).toMatchObject({ frameAssetId: "cat" });
    expect(await screen.findByText(/Next in line|Starting/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Draw it/ })).toBeNull();
  });

  it("names whoever really draws: the one they chose, or the only one who is there, who is chosen then", async () => {
    await second();
    studio.set({ imagesBy: "google" });
    show(<Iterate projectId={PROJECT} onNext={onNext} onFinish={() => undefined} />);
    await ready("openai", "google");
    expect(await screen.findByRole("button", { name: "Draw it with Gemini" })).toBeTruthy();
    studio.set({ imagesBy: "codex" });
    await ready("google");
    await userEvent.click(await screen.findByRole("button", { name: "Draw it with Gemini" }));
    await waitFor(() => expect(jobs("draw")).toHaveLength(1));
    expect(studio.settings.settings.imagesBy).toBe("google");
    expect(studio.requests.lastIndexOf("PATCH /api/settings")).toBeLessThan(studio.requests.lastIndexOf("POST /api/jobs"));
  });

  it.each(["made by hand", "added by writers whose ids sort first"])("goes on calling the same scene a stand-in when it moves to the front: %s", async (how) => {
    await second();
    const isAdded = how !== "made by hand";
    const id = isAdded ? "a-scene" : "s2";
    if (isAdded) {
      await patch("s2", { frameAssetId: null });
      await add("scene", id, { order: "a2", title: "The chin", status: "open", action: "", sound: "", frameAssetId: "cat" });
      await add("job", "written", { type: "write", input: { from: "film", add: 2, writer: "anthropic" }, status: "succeeded", attempt: 1, result: { sceneIds: [id], shotIds: [], replaced: 0 } });
    }
    const lent = () => store.list("scene", PROJECT).filter((one) => isStandIn(store, one)).map((one) => one.id);
    expect(lent()).toEqual([id]);
    show(<Iterate projectId={PROJECT} onNext={onNext} onFinish={() => undefined} />);
    for (let at = store.list("scene", PROJECT).findIndex((one) => one.id === id); at > 0; at--) await userEvent.click(button(`Move scene ${at + 1} up`));
    expect(store.list("scene", PROJECT)[0]?.id).toBe(id);
    expect(lent()).toEqual([id]);
    expect(screen.getAllByRole("listitem").map((each) => within(each).queryByText("Stand-in") !== null)).toEqual(isAdded ? [true, false, false] : [true, false]);
  });

  it("goes on to the shot, which has a prompt from then on", async () => {
    show(<Iterate projectId={PROJECT} onNext={onNext} onFinish={() => undefined} />);
    await userEvent.click(button(/^This is the shot/));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect(store.list("shot", PROJECT)).toMatchObject([{ data: { sceneId: "s1", beatIds: ["b1"] } }]);
  });
});

describe("the final take", () => {
  const asked: QuoteRequest[] = [];
  beforeEach(async () => {
    asked.length = 0;
    await add("shot", "shot", { sceneId: "s1", order: "a0", beatIds: ["b1"], title: "", camera: "", prompt: "The cat blinks.  Twice.\nThen it leaves.", characterIds: [], params: {}, frames: 72 });
    vi.spyOn(store.api, "quote").mockImplementation(async (request) => {
      asked.push(request);
      const { id, items } = request;
      await studio.write({ label: "Quote", ops: [{ op: "create", kind: "job", id, projectId: PROJECT, data: { type: "quote", input: { items }, status: "succeeded", attempt: 1, result: { centicredits: [47] } } }] }, WORKER);
      return [];
    });
  });
  const shoot = () => show(<Shoot projectId={PROJECT} onNext={onNext} />);
  const dialog = async () => within(await screen.findByRole("dialog", { name: "Shoot the final take" }));

  it("says what leaves before the price, and shows what was priced, word for word", async () => {
    await ready("higgsfield");
    const approve = vi.spyOn(store.api, "askApproval").mockResolvedValue([]);
    const decide = vi.spyOn(store.api, "decideApproval").mockResolvedValue([]);
    shoot();
    expect(screen.getByText(/“Get the price” sends Higgsfield the prompt above and this picture, as a small copy: cat.webp\./)).toBeTruthy();
    expect(asked).toEqual([]);
    await userEvent.click(button("Get the price"));
    const open = await dialog();
    const yes = await open.findByRole("button", { name: "Approve 0.47 credits" });
    const [item] = asked[0]?.items ?? [];
    expect(document.querySelector(".approve-prompt")?.textContent).toBe(item?.recipe.prompt);
    expect(item?.recipe.prompt).toContain("Twice.\nThen it leaves.");
    expect(open.queryByRole("checkbox")).toBeNull();
    expect([asked.length, approve.mock.calls.length]).toEqual([1, 0]);

    // Another prompt is another price, and nobody asks for that but the director.
    act(() => void store.change("Words", (tx) => tx.patch("shot", "shot", { prompt: "The cat stares." })));
    await waitFor(() => expect(open.getByRole<HTMLButtonElement>("button", { name: "Approve" }).disabled).toBe(true));
    expect(document.querySelector(".approve-prompt")).toBeNull();
    await bookingFor(store, PROJECT).approve(47, "");
    await new Promise((done) => setTimeout(done, 900));
    expect([asked.length, approve.mock.calls.length]).toEqual([1, 0]);
    await userEvent.click(open.getByRole("button", { name: "Cancel" }));
    await userEvent.click(button("Get the price"));
    await userEvent.click(await (await dialog()).findByRole("button", { name: "Approve 0.47 credits" }));
    await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
    expect(approve.mock.calls[0]?.[0]).toMatchObject({ quoteId: asked[1]?.id, capCenticredits: 47 });
    expect(yes.isConnected).toBe(false);
  });

  it("films nothing while a storyboard drawing is on its way or didn't work out", async () => {
    await ready("higgsfield");
    const drawing = { provider: "codex", model: "image_generation", prompt: "The cat looks away.", params: {}, referenceAssetIds: [] };
    await add("scene", "s2", { order: "a1", title: "The denial", status: "open", action: "The cat looks away.", sound: "", frameAssetId: "cat" });
    await add("shot", "shot2", { sceneId: "s2", order: "a0", beatIds: [], title: "", camera: "", prompt: "The cat looks away.", characterIds: [], params: {}, frames: 48 });
    await add("job", "draw", { type: "draw", input: { shotId: "shot2", takeId: "drawn", recipe: drawing }, status: "running", attempt: 1, progress: { message: "Drawing" } });
    await add("take", "drawn", { shotId: "shot2", number: 1, jobId: "draw", recipe: drawing, status: "waiting" });
    shoot();
    const isOpen = () => {
      expect(screen.queryByText(/It’s being filmed/)).toBeNull();
      expect(screen.queryByText("The drawing got lost.")).toBeNull();
      expect(within(screen.getByRole("group", { name: "Which scene" })).getAllByRole("radio")).toHaveLength(2);
      expect(button("Skip for now")).toBeTruthy();
      expect(button("Get the price").disabled).toBe(false);
    };
    isOpen();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /^1\./ }).checked).toBe(true);
    // Also for the very scene that is being drawn, and then for one whose drawing failed.
    await userEvent.click(screen.getByRole("radio", { name: /^2\./ }));
    isOpen();
    await patch("drawn", { status: "failed", reason: "The drawing got lost." });
    await waitFor(() => expect(store.get("take", "drawn")?.data.status).toBe("failed"));
    isOpen();
    await userEvent.click(button("Get the price"));
    await (await dialog()).findByRole("button", { name: "Approve 0.47 credits" });
    expect(asked[0]?.items).toMatchObject([{ shotId: "shot2" }]);
    // A clip of it is another thing, also while it is drawn again.
    const clip = { ...drawing, provider: "higgsfield", model: "kling4_0" };
    await add("take", "again", { shotId: "shot2", number: 2, recipe: drawing, status: "waiting" });
    await add("take", "clip", { shotId: "shot2", number: 3, recipe: clip, status: "waiting" });
    expect(screen.getByText(/It’s being filmed/)).toBeTruthy();
  });

  it("goes to whoever they choose, in what that one counts in", async () => {
    await ready("higgsfield");
    studio.keys.set("fal", "made-up");
    shoot();
    await userEvent.click(screen.getByRole("radio", { name: "fal.ai" }));
    // Its price is in the registry, so nobody hears of anything before the yes.
    expect(document.querySelector(".welcome-sent")?.textContent).toBe("“Get the price” works it out on this computer and sends nothing. Only if you approve the price does fal.ai get the prompt above and this picture, as a small copy: cat.webp.");
    await screen.findByRole("region", { name: "fal.ai is connected" });
    await userEvent.click(button("Get the price"));
    await (await dialog()).findByRole("button", { name: "Approve $0.47" });
    expect(asked[0]?.items).toMatchObject([{ shotId: "shot", recipe: { provider: "fal", model: "kling/v4/image-to-video", params: { duration: 3, resolution: "720p", roles: { cat: "start_image_url" } }, referenceAssetIds: ["cat"] } }]);
    expect(bookingFor(store, PROJECT).provider()).toBe("fal");
    // Nobody presses this with a yes to credits.
    const approve = vi.spyOn(store.api, "askApproval");
    await pressAs({ limit: 100, words: "Yes." }, () => bookingFor(store, PROJECT).approve(47, ""));
    expect(approve).not.toHaveBeenCalled();
  });

  it("has the price again after a reload, while it is for the same thing", async () => {
    await ready("higgsfield");
    shoot();
    await userEvent.click(button("Get the price"));
    await (await dialog()).findByRole("button", { name: "Approve 0.47 credits" });
    const again = async () => {
      cleanup();
      store.close();
      store = await reload();
      await vi.waitFor(() => expect(store.hasProject(PROJECT) && store.status === "live").toBe(true));
      shoot();
    };
    await again();
    await (await dialog()).findByRole("button", { name: "Approve 0.47 credits" });
    expect(document.querySelector(".approve-prompt")?.textContent).toBe(quoteItems(store, asked[0]?.id ?? "")[0]?.recipe.prompt);
    expect(asked).toHaveLength(1);
    // Closed, it stays closed, and the price holds.
    await userEvent.click((await dialog()).getByRole("button", { name: "Cancel" }));
    expect(button("Review 0.47 credits")).toBeTruthy();
    // For other words it is worth nothing.
    act(() => void store.change("Words", (tx) => tx.patch("shot", "shot", { prompt: "Nobody moves." })));
    await settled(store);
    await again();
    await waitFor(() => expect(button("Get the price")).toBeTruthy());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("takes no yes to a request from before a reload once the shot has other words, and gets a new price instead", async () => {
    await ready("higgsfield");
    shoot();
    await userEvent.click(button("Get the price"));
    await (await dialog()).findByRole("button", { name: "Approve 0.47 credits" });
    const [quote] = asked;
    const [item] = quote?.items ?? [];
    // The question got to the studio, and the page went away before the yes did.
    const approval: DataOf<"approval"> = { provider: "higgsfield", shotIds: ["shot"], capCenticredits: 47, basis: "", status: "requested", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "" };
    const work: DataOf<"job"> = { type: "generate", input: { quoteId: quote?.id, shotId: "shot", takeId: "take", recipe: { ...item?.recipe, costCenticredits: 47 } }, status: "queued", attempt: 0, paid: { provider: "higgsfield", model: "m", approvalId: "old", quoteCenticredits: 47, reservedCenticredits: 0, state: "quoted" } };
    await act(async () => void (await studio.write({ label: "Asked", ops: [{ op: "create", kind: "approval", id: "old", projectId: PROJECT, data: approval }, { op: "create", kind: "job", id: "work", projectId: PROJECT, data: work }] }, { type: "owner", name: "Director" })));
    const again = async () => {
      cleanup();
      store.close();
      store = await reload();
      await vi.waitFor(() => expect(store.hasProject(PROJECT) && store.status === "live").toBe(true));
      const quoteAgain = vi.spyOn(store.api, "quote").mockImplementation(async (request) => {
        asked.push(request);
        return [];
      });
      const decide = vi.spyOn(store.api, "decideApproval").mockResolvedValue([]);
      shoot();
      return { quoteAgain, decide };
    };
    const { decide } = await again();
    const open = within(await screen.findByRole("dialog", { name: "Shoot 1 shot" }));
    const yes = open.getByRole<HTMLButtonElement>("button", { name: "Approve 0.47 credits" });
    expect(yes.disabled).toBe(false);
    expect(document.querySelector(".approve-prompt")?.textContent).toBe(item?.recipe.prompt);

    act(() => void store.change("Words", (tx) => tx.patch("shot", "shot", { prompt: "The cat stares." })));
    await waitFor(() => expect(yes.disabled).toBe(true));
    expect(open.getByText(/This changed after it was priced/)).toBeTruthy();
    expect(document.querySelector(".approve-prompt")).toBeNull();
    await bookingFor(store, PROJECT).decide("old", "approved");
    expect(decide).not.toHaveBeenCalled();
    await settled(store);

    // After another reload it isn't even asked, and only a new price goes on. The old question goes away with that.
    const after = await again();
    expect(await screen.findByText("You changed it since it was priced, so it needs a new price.")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Review/ })).toBeNull();
    await userEvent.click(button("Get the price"));
    await waitFor(() => expect(after.quoteAgain).toHaveBeenCalledTimes(1));
    expect(asked.at(-1)?.items[0]?.recipe.prompt).toContain("The cat stares.");
    expect(after.decide.mock.calls).toEqual([["old", { decision: "declined" }]]);
  });

  it("only follows what was sent, and leaves it to the director when nobody knows", async () => {
    await ready("higgsfield");
    const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "The cat blinks.", params: {}, referenceAssetIds: [] };
    const paid = { provider: "higgsfield", model: "kling4_0", approvalId: "a", quoteCenticredits: 47, reservedCenticredits: 47, state: "submitted" as const };
    await add("job", "paid", { type: "generate", input: { quoteId: "q", shotId: "shot", takeId: "take", recipe }, status: "running", attempt: 1, paid, progress: { message: "Rendering" } });
    await add("take", "take", { shotId: "shot", number: 1, jobId: "paid", recipe, status: "waiting" });
    shoot();
    expect(screen.getByText(/It’s being filmed: Rendering/)).toBeTruthy();
    const noWayToBuy = () => expect(screen.queryByRole("button", { name: /price|again|Approve|Review/i })).toBeNull();
    noWayToBuy();
    await patch("paid", { status: "failed", error: "The answer got lost.", paid: { ...paid, state: "unknown" } });
    expect(await screen.findByRole("button", { name: "It never charged" })).toBeTruthy();
    noWayToBuy();
    expect(button(/^Finish setup/)).toBeTruthy();
    expect(factsOf(store, PROJECT).hasTake).toBe(false);
  });

  it("can be skipped, with nothing asked", async () => {
    shoot();
    await userEvent.click(button("Skip for now"));
    expect(onNext).toHaveBeenCalledTimes(1);
    expect([asked, jobs("quote")]).toEqual([[], []]);
  });
});
