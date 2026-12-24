import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proofTag } from "../kit/proof-tag";
import ProductPage from "../products/ProductPage";
import { productAt } from "../products/products";
import { type DataOf, newId } from "../protocol";
import { go } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { openOffers } from "./Offers";

let store: Store;
let studio: FakeStudio;
const kit = (more: Partial<DataOf<"brand">> = {}): DataOf<"brand"> => ({ name: "Radio", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more });
const DRAFT = { look: "Felt.", voice: "Dry.", tone: { rating: "PG", never: ["Smoking"] }, taglines: ["Tune in."] };
const write = (kind: string, id: string, data: object) => studio.write({ label: "Test", ops: [{ op: "create", kind, id, projectId: null, data }] } as Parameters<FakeStudio["write"]>[0]);
const drafted = (draft: object = DRAFT) => write("job", newId(), { type: "kit", input: { productId: "radio" }, status: "succeeded", result: { draft }, attempt: 1 });
const now = () => productAt(store, "radio")!.kit.data;

async function open(more: Partial<DataOf<"brand">> = {}): Promise<void> {
  studio = new FakeStudio();
  await write("brand", "radio", kit(more));
  store = await Store.open({ database: `draft-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
  await vi.waitFor(() => expect(productAt(store, "radio")).toBeDefined());
  go("/products/radio");
  render(<StoreProvider store={store}><ProductPage /></StoreProvider>);
}

beforeEach(() => {
  localStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
});
afterEach(() => {
  cleanup();
  store.close();
});

describe("an empty book", () => {
  it("begins with what it is, and asks ALM for the rest with his words saved first", async () => {
    await open();
    const ask = vi.spyOn(store, "startJob").mockResolvedValue(undefined as never);
    await userEvent.type(await screen.findByRole("textbox", { name: "What it is" }), "A radio for one friend.");
    // Not in the studio yet, and safe on this device all the same.
    expect(localStorage.getItem("alm.draft.kit.start.radio")).toBe("A radio for one friend.");
    await userEvent.click(screen.getByRole("button", { name: /^Draft the rest/ }));
    await waitFor(() => expect(ask).toHaveBeenCalledWith(expect.objectContaining({ type: "kit", projectId: null, input: { productId: "radio" } })));
    expect(now().product).toBe("A radio for one friend.");
    expect(store.waitingCount).toBe(0);
  });

  it("shows the draft, and nothing of it counts until he takes it", async () => {
    await open();
    await act(() => drafted());
    const offers = within(await screen.findByRole("region", { name: "ALM’s first draft" }));
    expect(now().voice).toBe("");
    await userEvent.click(offers.getByRole("button", { name: "Leave taglines out" }));
    expect(offers.queryByText("Tune in.")).toBeNull();
    await userEvent.click(offers.getByRole("button", { name: "Take all of it" }));
    expect(now()).toMatchObject({ look: "Felt.", voice: "Dry.", tone: { rating: "PG", never: ["Smoking"] } });
    expect(now().taglines).toBeUndefined();
    expect(screen.queryByRole("region", { name: "ALM’s first draft" })).toBeNull();
    act(() => void store.undo());
    expect(now()).toMatchObject({ voice: "" });
  });
});

it("goes through the draft part by part without the page moving, and offers all of a new one", async () => {
  await open();
  await act(() => drafted());
  await userEvent.click(await screen.findByRole("button", { name: "Take voice" }));
  // The first page stays on top until nothing is offered any more.
  expect(screen.getByRole("textbox", { name: "What it is" })).toBeDefined();
  await userEvent.click(await screen.findByRole("button", { name: "Leave look out" }));
  await new Promise((done) => setTimeout(done, 5));
  await act(() => drafted({ look: "Paper." }));
  expect(await screen.findByText("Paper.")).toBeDefined();
});

it("lets him clear what it is", async () => {
  await open({ product: "A radio." });
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "What it is" });
  await userEvent.clear(field);
  await userEvent.tab();
  expect(now().product).toBeUndefined();
  expect(field.value).toBe("");
});

it("never offers what he has written himself, and fills up only the rest of how far it goes", async () => {
  expect(openOffers(kit({ voice: "Warm.", tone: { rating: "R" } }), DRAFT as never, ["look"])).toEqual(["tone", "taglines"]);
  expect(openOffers(kit({ tone: { rating: "R", never: ["Guns"] } }), { tone: { rating: "PG", never: ["Smoking"] } }, [])).toEqual([]);
  await open({ voice: "Warm.", tone: { rating: "R" } });
  await act(() => drafted());
  await userEvent.click(await screen.findByRole("button", { name: "Take how far it goes" }));
  expect(now().tone).toEqual({ rating: "R", never: ["Smoking"] });
});

it("shows the newest test picture of each kind, and draws them again when he asks", async () => {
  await open({ look: "Felt." });
  const picture = (name: string) => write("asset", newId(), { sha256: name, name: `Radio, ${name}.png`, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [proofTag("radio")], derived: { poster: name } });
  const ask = vi.spyOn(store, "startJob").mockResolvedValue(undefined as never);
  expect(await screen.findByRole("button", { name: "Draw three test pictures" })).toBeDefined();
  await act(async () => { for (const name of ["a card", "a person", "a place"]) await picture(name); });
  await waitFor(() => expect(screen.getAllByRole("link", { name: /^Radio, a / }).map((link) => link.getAttribute("aria-label"))).toEqual(["Radio, a person", "Radio, a place", "Radio, a card"]));
  await userEvent.click(screen.getByRole("button", { name: "Draw them again" }));
  await waitFor(() => expect(ask).toHaveBeenCalledWith(expect.objectContaining({ type: "proof", input: { productId: "radio" } })));
});
