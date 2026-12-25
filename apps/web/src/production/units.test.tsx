import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Reply } from "../genui/Card";
import type { DataOf, EditableKind } from "../protocol";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { pressAs } from "../ui/pressing";
import { ApproveDialog } from "./ApproveDialog";
import { Booking, priceIn } from "./booking";
import { spendingLine } from "./spending";

let studio: FakeStudio;
let store: Store;
const recipe = (provider: string) => ({ provider, model: "m", prompt: "", params: {}, referenceAssetIds: [] });
async function add<K extends EditableKind | "job" | "approval">(kind: K, id: string, data: DataOf<K>): Promise<void> {
  await act(async () => void (await studio.write({ label: "Seed", ops: [{ op: "create", kind, id, projectId: PROJECT, data }] })));
  await waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
const approval = (provider: string, more: Partial<DataOf<"approval">> = {}): DataOf<"approval"> => ({ provider, shotIds: ["pot"], capCenticredits: 123, basis: "", status: "requested", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "", ...more });
const quote = (id: string, providers: string[]) => add("job", id, { type: "quote", input: { items: providers.map((provider) => ({ shotId: "pot", recipe: recipe(provider) })) }, status: "succeeded", attempt: 1, result: { centicredits: providers.map(() => 123) } });

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  ({ store, studio } = await openFilm([{ id: "s1", title: "The kitchen", beats: [{ id: "b1", speaker: "Karen", line: "My pot." }] }]));
  await add("shot", "pot", { sceneId: "s1", order: "a0", beatIds: ["b1"], title: "The pot", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.close();
});

it.each([["fal", "$1.23", "fal.ai", "usd"], ["elevenlabs", "1.23 credits", "ElevenLabs", undefined], ["higgsfield", "1.23 credits", "Higgsfield", undefined]])("asks for the money of %s in what it counts in", async (provider, price, name, unit) => {
  await add("approval", "a", approval(provider));
  const booking = new Booking(store, PROJECT);
  render(<StoreProvider store={store}><ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => undefined} /></StoreProvider>);
  act(() => booking.open({ approvalId: "a" }));
  const dialog = await screen.findByRole("dialog");
  const yes = within(dialog).getByRole("button", { name: `Approve ${price}` });
  expect([yes.dataset.cost, yes.dataset.costUnit]).toEqual(["123", unit]);
  expect(dialog.textContent).toContain(`${price}to ${name}`);
});

it("shows a request with the very words that wait to be sent, once for the same twice", async () => {
  await add("approval", "a", approval("fal", { capCenticredits: 246 }));
  const prompt = "The pot boils.\n\n  Slow push in.";
  // What the shot says by now is something else.
  for (const id of ["g1", "g2"]) await add("job", id, { type: "generate", input: { quoteId: "q", shotId: "pot", takeId: id, recipe: { ...recipe("fal"), prompt, params: { duration: 5 }, costCenticredits: 123 } }, status: "queued", attempt: 0, paid: { provider: "fal", model: "m", approvalId: "a", quoteCenticredits: 123, reservedCenticredits: 0, state: "quoted" } });
  const booking = new Booking(store, PROJECT);
  render(<StoreProvider store={store}><ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => undefined} /></StoreProvider>);
  act(() => booking.open({ approvalId: "a" }));
  const sent = within(await screen.findByRole("region", { name: "Exactly what is sent" }));
  expect(sent.getAllByRole("listitem")).toHaveLength(1);
  expect(sent.getByText("1A · The pot, 2 times")).toBeTruthy();
  expect(document.querySelector(".approve-prompt")?.textContent).toBe(prompt);
  expect(sent.getByText("m · duration 5")).toBeTruthy();
});

it("takes no yes to what an agent asked for once the shot or the line has changed", async () => {
  // Its own words, which were never those of the shot.
  const generate = (what: object, prompt: string): DataOf<"job"> => ({ type: "generate", input: { quoteId: "q", recipe: { ...recipe("fal"), prompt }, ...what }, status: "queued", attempt: 0, paid: { provider: "fal", model: "m", approvalId: "a", quoteCenticredits: 123, reservedCenticredits: 0, state: "quoted" } });
  await add("job", "g1", generate({ shotId: "pot", takeId: "t" }, "A pot, from above."));
  await add("job", "g2", generate({ beatId: "b1", line: "My pot." }, "My pot!"));
  await add("approval", "a", approval("fal", { beatIds: ["b1"] }));
  const booking = new Booking(store, PROJECT);
  render(<StoreProvider store={store}><ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => undefined} /></StoreProvider>);
  act(() => booking.open({ approvalId: "a" }));
  const yes = within(await screen.findByRole("dialog")).getByRole<HTMLButtonElement>("button", { name: "Approve $1.23" });
  expect(yes.disabled).toBe(false);
  await new Promise((done) => setTimeout(done, 5));
  act(() => void store.change("Words", (tx) => tx.patch("beat", "b1", { line: "Your pot." })));
  await waitFor(() => expect(yes.disabled).toBe(true));
  expect(screen.queryByRole("region", { name: "Exactly what is sent" })).toBeNull();
  const decide = vi.spyOn(store.api, "decideApproval").mockResolvedValue([]);
  await booking.decide("a", "approved");
  expect(decide).not.toHaveBeenCalled();
  await booking.decide("a", "declined");
  expect(decide).toHaveBeenCalledExactlyOnceWith("a", { decision: "declined" });
});

it("never adds a price in dollars to one in credits", async () => {
  await quote("both", ["fal", "higgsfield"]);
  expect(priceIn(store.get("job", "both"))).toBeUndefined();
  await quote("dollars", ["fal", "fal"]);
  expect(priceIn(store.get("job", "dollars"))).toMatchObject({ provider: "fal", total: 246 });
  await add("approval", "a", approval("fal", { status: "approved", capCenticredits: 2000, spentCenticredits: 246 }));
  await add("approval", "b", approval("higgsfield", { status: "approved", capCenticredits: 2000, spentCenticredits: 500 }));
  expect(spendingLine(store).split(". ").toSorted()).toEqual(["$2.46 of $20.00 approved spent", "5 of 20 approved credits spent"]);
  // An approval in one pays for nothing in the other.
  const booking = new Booking(store, PROJECT);
  expect(booking.roomFor(100, ["pot"], undefined, "fal")?.id).toBe("a");
  expect(booking.roomFor(100, ["pot"])?.id).toBe("b");
});

it("takes a yes to credits for no yes to dollars", async () => {
  await add("approval", "a", approval("fal"));
  const booking = new Booking(store, PROJECT);
  const decide = vi.spyOn(store.api, "decideApproval").mockResolvedValue([]);
  pressAs({ limit: 123, words: "Yes." }, () => void booking.decide("a", "approved"));
  expect(decide).not.toHaveBeenCalled();
  expect(store.notice?.text).toMatch(/hadn’t agreed to that price/);
  pressAs({ limit: 123, words: "Yes, $1.23.", unit: "usd" }, () => void booking.decide("a", "approved"));
  await waitFor(() => expect(decide).toHaveBeenCalledTimes(1));
});

it("shows a price from fal.ai on a card in dollars, and offers no button that asks Higgsfield", async () => {
  await quote("q", ["fal"]);
  const card = `{"op":"add","path":"/root","value":"a"}\n${JSON.stringify({ op: "add", path: "/elements/a", value: { type: "CostQuote", props: { quoteId: "q" } } })}`;
  render(<StoreProvider store={store}><Reply text={card} /></StoreProvider>);
  expect(screen.getByRole("region", { name: "Price" }).textContent).toBe("1 shot$1.23 to fal.aiProduction can’t buy from fal.ai yet.");
  expect(screen.queryByRole("button")).toBeNull();
});
