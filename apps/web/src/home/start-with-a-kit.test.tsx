import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { productsOf } from "../products/products";
import { newId } from "../protocol";
import { go, here } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import Home from "./Home";

let studio: FakeStudio;
let store: Store;
const kit = (name: string, more: object = {}) => ({ name, version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more });

beforeEach(() => {
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  localStorage.clear();
  sessionStorage.clear();
  go("/");
  studio = new FakeStudio();
});
afterEach(() => {
  cleanup();
  store.close();
});

async function open(kits: Record<string, object> = {}): Promise<void> {
  await studio.write({ label: "Seed", ops: Object.entries(kits).map(([id, data]) => ({ op: "create" as const, kind: "brand", id, projectId: null, data: { ...data } })) });
  store = await Store.open({ database: newId(), pauseMs: 20, api: new Api(studio.fetch) });
  store.start();
  await waitFor(() => expect(store.status).toBe("live"));
  render(<StoreProvider store={store}><Home /></StoreProvider>);
}
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "A new idea" });
const films = () => store.list("project").map(({ data }) => data);
const jobs = () => [...studio.entities.values()].flatMap((one) => (one.kind === "job" ? [one.data] : []));
const goal = () => screen.getByRole("button", { name: /^What it is for/ }).getAttribute("aria-label");
const bring = (...files: File[]) => userEvent.upload(screen.getByLabelText("Upload a brand or style brief"), files);
const brief = (name = "Acme_Brand-Brief_v2.txt", words = " Dry, never cruel.\r\n\r\nOrange. ") => new File([words], name, { type: "text/plain" });

describe("something new", () => {
  it("takes one step, with Video / Film chosen and the caret in the box", async () => {
    await open();
    expect(document.activeElement).toBe(box());
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Video / Film" }).checked).toBe(true);
    expect(goal()).toBe("What it is for: without a Brand Kit");
    await userEvent.keyboard("A lamp hums.{Enter}");
    expect(films()).toEqual([expect.objectContaining({ type: "commercial", idea: "A lamp hums." })]);
    expect(films()[0]).not.toHaveProperty("brandId");
  });

  it("can be something else before a word is written, and stays it when a picture lands", async () => {
    await open();
    const choice = screen.getByRole("radio", { name: "Image" });
    // Whatever is inert can't be pressed, and nobody hears of it.
    expect(choice.closest("[inert]")).toBeNull();
    expect(screen.getByText("Capture").closest("[inert]")).not.toBeNull();
    await userEvent.click(choice);
    fireEvent.drop(box().form as HTMLFormElement, { dataTransfer: { types: ["Files"], files: [new File(["p"], "lamp.png", { type: "image/png" })], getData: () => "" } });
    expect(films()).toEqual([]);
    await userEvent.type(box(), "A lamp{Enter}");
    expect(films().map(({ type }) => type)).toEqual(["image"]);
  });
});

describe("what it is for, chosen before a word is written", () => {
  const choose = (role: "menuitemradio" | "menuitem", name: string) => {
    fireEvent.click(screen.getByRole("button", { name: /^What it is for/ }));
    fireEvent.click(screen.getByRole(role, { name, hidden: true }));
  };
  const campaign = async () => {
    await act(async () => void (await studio.write({ label: "Campaign", ops: [{ op: "create", kind: "campaign", id: "grandma", projectId: null, data: { name: "Talk to your Grandma", productId: "wt" } }] })));
    await waitFor(() => expect(store.get("campaign", "grandma")).toBeDefined());
  };

  it("is still that when the words name another brand, for a campaign and for none", async () => {
    await open({ wt: kit("Whistle-Stop"), acme: kit("Acme") });
    await campaign();
    choose("menuitemradio", "Whistle-Stop, Talk to your Grandma");
    await userEvent.type(box(), "A lamp for Acme.");
    expect(goal()).toBe("What it is for: for Whistle-Stop, Talk to your Grandma");
    await userEvent.type(box(), "{Enter}");
    expect(films()).toEqual([expect.objectContaining({ brandId: "wt", campaignId: "grandma" })]);

    choose("menuitemradio", "No Brand Kit");
    await userEvent.type(box(), "Another for Acme.");
    expect(goal()).toBe("What it is for: without a Brand Kit");
    await userEvent.type(box(), "{Enter}");
    expect(films().find(({ idea }) => idea === "Another for Acme.")).not.toHaveProperty("brandId");
  });

  it("is the kit of a brief that came first, also when he comes back from choosing it", async () => {
    await open({ wt: kit("Whistle-Stop") });
    await bring(brief());
    await waitFor(() => expect(goal()).toBe("What it is for: for Acme"));
    localStorage.setItem("alm.ideas.other", JSON.stringify({ text: "From another window", seen: { other: 1 }, time: 1 }));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(await screen.findByText(/^Also here from another window/)).toBeTruthy();
    expect(box().value).toBe("");
    await userEvent.type(box(), "A lamp for Whistle-Stop.");
    expect(goal()).toBe("What it is for: for Acme");
    await userEvent.type(box(), "{Enter}");
    expect(films()[0]?.brandId).toBe(productsOf(store).find(({ name }) => name === "Acme")?.id);
  });

  it("goes with the words when he takes all of them out again", async () => {
    await open({ wt: kit("Whistle-Stop"), acme: kit("Acme") });
    choose("menuitemradio", "Whistle-Stop");
    await userEvent.type(box(), "A lamp");
    await userEvent.clear(box());
    await userEvent.type(box(), "For Acme.");
    expect(goal()).toBe("What it is for: for Acme");
  });
});

describe("a brief that comes along", () => {
  it("starts a Brand Kit by its name, which ALM drafts from it, and the film is for that", async () => {
    await open();
    await userEvent.type(box(), "A lamp hums.");
    await bring(brief());
    await waitFor(() => expect(goal()).toBe("What it is for: for Acme"));
    await waitFor(() => expect(jobs()).toHaveLength(1));
    const [{ id, kit: made }] = productsOf(store) as [ReturnType<typeof productsOf>[number]];
    expect(jobs()[0]).toMatchObject({ type: "kit", input: { productId: id, brief: "Dry, never cruel.\n\nOrange." } });
    // Its words are for ALM to draft from. What the kit says is up to the director.
    expect(made.data).toEqual(kit("Acme"));
    await waitFor(() => expect(store.notice?.text).toBe("ALM is drafting Acme from your brief. The draft waits in its Brand Kit until you take it."));
    await userEvent.type(box(), "{Enter}");
    expect(films()[0]?.brandId).toBe(id);
  });

  it("goes to the kit that is chosen, and leaves every word of it as it is", async () => {
    const own = kit("Whistle-Stop", { voice: "Warm.", look: "Wool." });
    await open({ wt: own });
    await userEvent.type(box(), "A lamp hums.");
    fireEvent.click(screen.getByRole("button", { name: /^What it is for/ }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Whistle-Stop", hidden: true }));
    await bring(brief());
    await waitFor(() => expect(jobs()).toEqual([expect.objectContaining({ type: "kit", input: { productId: "wt", brief: "Dry, never cruel.\n\nOrange." } })]));
    expect(productsOf(store).map(({ kit: { data } }) => data)).toEqual([own]);
    expect(goal()).toBe("What it is for: for Whistle-Stop");
  });

  it("can be for another brand than the one ALM came to by itself", async () => {
    await open({ wt: kit("Whistle-Stop") });
    await userEvent.type(box(), "A lamp for Whistle-Stop.");
    expect(goal()).toBe("What it is for: for Whistle-Stop");
    fireEvent.click(screen.getByRole("button", { name: /^What it is for/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Upload a brief for a new Brand Kit", hidden: true }));
    await bring(brief());
    await waitFor(() => expect(goal()).toBe("What it is for: for Acme"));
    await waitFor(() => expect(jobs().map(({ input }) => input.productId)).toEqual([productsOf(store).find(({ name }) => name === "Acme")?.id]));
  });

  it("brings pictures into the look, but never a photo of somebody", async () => {
    await open({ wt: kit("Whistle-Stop") });
    await userEvent.type(box(), "For Whistle-Stop.");
    await bring(new File(["felt"], "felt.png", { type: "image/png" }));
    await waitFor(() => expect(productsOf(store)[0]?.kit.data.lookAssetIds).toHaveLength(1));
    const [asset] = store.list("asset");
    expect(asset?.data).toMatchObject({ name: "felt.png" });
    expect(asset?.data).not.toHaveProperty("photoOfPerson");
    await waitFor(() => expect(store.waitingCount).toBe(0));
    // Pictures alone say nothing that ALM could draft from.
    expect(jobs().filter(({ type }) => type === "kit")).toEqual([]);

    await act(async () => void (await studio.write({ label: "It is Percy", ops: [{ op: "patch", id: asset!.id, baseRev: asset!.rev, patch: { photoOfPerson: true } }, { op: "patch", id: "wt", baseRev: productsOf(store)[0]!.kit.rev, patch: { lookAssetIds: null } }] })));
    await waitFor(() => expect(store.get("asset", asset!.id)?.data.photoOfPerson).toBe(true));
    await bring(new File(["felt"], "felt.png", { type: "image/png" }));
    await waitFor(() => expect(store.notice?.text).toBe("felt.png is a photo of somebody, so it isn’t in the look of the brand."));
    expect(productsOf(store)[0]?.kit.data.lookAssetIds ?? []).toEqual([]);
  });

  it("keeps pictures for a private kit in the Private workspace", async () => {
    await open({ hats: kit("Hard hats", { workspace: "private" }) });
    await userEvent.type(box(), "For Hard hats.");
    await bring(new File(["hat"], "hat.png", { type: "image/png" }));
    await waitFor(() => expect(productsOf(store)[0]?.kit.data.lookAssetIds).toHaveLength(1));
    expect(store.list("asset").map(({ data }) => data.workspace)).toEqual(["private"]);
  });

  it("says why it can't be read, and starts nothing", async () => {
    await open();
    await userEvent.type(box(), "A lamp hums.");
    await bring(new File(["Just words."], "brief.pdf", { type: "application/pdf" }));
    await waitFor(() => expect(store.notice?.text).toBe("ALM can’t read brief.pdf. It isn’t a PDF. Paste the words, or save it as .docx or .txt."));
    expect(goal()).toBe("What it is for: without a Brand Kit");
    expect(productsOf(store)).toEqual([]);
    await userEvent.type(box(), "{Enter}");
    expect(films()).toHaveLength(1);
  });

  it("is waited for when he sends the idea while it is read", async () => {
    await open();
    await userEvent.type(box(), "A lamp hums.");
    const slow = brief();
    let arrive = () => undefined as void;
    slow.arrayBuffer = () => new Promise((done) => (arrive = () => done(new TextEncoder().encode("Dry.").buffer)));
    await bring(slow);
    await waitFor(() => expect(goal()).toBe("What it is for: reading your brief"));
    // A long text has the whole page, and the same words are at the foot of it.
    fireEvent.input(box(), { target: { value: `A lamp hums. ${"It hums on. ".repeat(30)}` } });
    await screen.findByRole("button", { name: /^Put it aside/ });
    expect(goal()).toBe("What it is for: reading your brief");
    fireEvent.click(screen.getByRole("button", { name: /^Start the writers/ }));
    expect(films()).toEqual([]);
    act(() => arrive());
    await waitFor(() => expect(films()).toHaveLength(1));
    expect(films()[0]?.brandId).toBe(productsOf(store)[0]?.id);
  });

  it("isn't needed to build a Brand Kit, and his words wait for him", async () => {
    await open();
    await userEvent.type(box(), "A lamp hums.");
    fireEvent.click(screen.getByRole("button", { name: /^What it is for/ }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Build a Brand Kit with ALM", hidden: true }));
    expect(here()).toMatchObject({ kind: "page", page: "products", item: "new" });
    cleanup();
    render(<StoreProvider store={store}><Home /></StoreProvider>);
    expect(box().value).toBe("A lamp hums.");
  });
});
