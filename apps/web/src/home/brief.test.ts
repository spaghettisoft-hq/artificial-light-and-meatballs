import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { productAt } from "../products/products";
import { LONGEST_BRIEF, newId } from "../protocol";
import { Api, Store } from "../store";
import { FakeStudio } from "../test/studio";
import { bringBrief, nameFrom } from "./brief";

let studio: FakeStudio;
let store: Store;
const kit = (name: string, more: object = {}) => ({ name, version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more });
const film = { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
const picture = (name = "felt.png") => new File([name], name, { type: "image/png" });

beforeEach(() => {
  studio = new FakeStudio();
});
afterEach(() => store?.close());

async function open(made: Record<string, [kind: string, data: object]>): Promise<void> {
  await studio.write({ label: "Seed", ops: Object.entries(made).map(([id, [kind, data]]) => ({ op: "create" as const, kind, id, projectId: null, data: { ...data } })) });
  store = await Store.open({ database: newId(), pauseMs: 20, api: new Api(studio.fetch) });
  store.start();
  await vi.waitFor(() => expect(Object.entries(made).every(([id, [kind]]) => store.get(kind as "brand", id))).toBe(true));
}

describe("pictures in a brief", () => {
  it("for a campaign are its own look, and its Brand Kit stays as it is", async () => {
    // A film is made with the kit, so a change to it would start its next version.
    await open({ wt: ["brand", kit("Whistle-Stop")], grandma: ["campaign", { name: "Talk to your Grandma", productId: "wt" }], film: ["project", { ...film, brandId: "wt" }] });
    await bringBrief(store, [picture("felt.png"), picture("wool.png")], { product: productAt(store, "wt"), campaign: store.get("campaign", "grandma"), title: "" });
    await vi.waitFor(() => expect(store.get("campaign", "grandma")?.data.lookAssetIds).toHaveLength(2));
    expect(store.list("asset").map(({ data }) => data.name).sort()).toEqual(["felt.png", "wool.png"]);
    expect(store.list("brand").map(({ id, data }) => [id, data])).toEqual([["wt", kit("Whistle-Stop")]]);
  });

  it.each([
    ["the first version is gone", true],
    ["only the newest version is private", false],
  ])("stay private when the kit is, also when %s", async (_, isGone) => {
    await open({ v1: ["brand", kit("Hard hats", isGone ? { workspace: "private" } : {})], v2: ["brand", kit("Hard hats", { version: 2, previousId: "v1", productId: "v1", workspace: "private" })] });
    if (isGone) store.change("Delete", (tx) => tx.delete("v1"));
    await bringBrief(store, [picture()], { product: productAt(store, "v1"), campaign: undefined, title: "" });
    await vi.waitFor(() => expect(store.get("brand", "v2")?.data.lookAssetIds).toHaveLength(1));
    expect(store.list("asset").map(({ data }) => data.workspace)).toEqual(["private"]);
  });
});

describe("a long brief", () => {
  const sent = async (words: string): Promise<string> => {
    await open({ wt: ["brand", kit("Whistle-Stop")] });
    await bringBrief(store, [new File([words], "a.txt", { type: "text/plain" })], { product: productAt(store, "wt"), campaign: undefined, title: "" });
    await vi.waitFor(() => expect(store.list("job", null)).toHaveLength(1));
    return String(store.list("job", null)[0]?.data.input.brief);
  };

  it("goes whole when it has as many letters as the studio takes, however large they are", async () => {
    const words = "🍝".repeat(LONGEST_BRIEF);
    expect(await sent(words)).toBe(words);
  });

  it("is never cut through the middle of a letter", async () => {
    expect(await sent(`a${"🍝".repeat(LONGEST_BRIEF)}`)).toBe(`a${"🍝".repeat(LONGEST_BRIEF - 1)}`);
  });

  it("is cut at the end of a paragraph", async () => {
    const first = "🍝".repeat(LONGEST_BRIEF - 10);
    expect(await sent(`${first}\n\nThe next paragraph is over the edge.`)).toBe(first);
  });
});

describe("a Brand Kit from a file", () => {
  it.each([
    ["Whistle-Stop_Brand-Guidelines_v2 (1).pdf", "Whistle-Stop"],
    ["Brand Brief - Acme.docx", "Acme"],
    ["acme.txt", "acme"],
    ["Bookworm Kitchen.pdf", "Bookworm Kitchen"],
    ["7 Up style guide 2026 FINAL.pdf", "7 Up"],
    ["brand-brief-final.pdf", ""],
    ["Studio 54 brief.pdf", "Studio 54"],
    [`${"Very ".repeat(20)}long.md`, "Very Very Very Very Very Very Very Very Very Ver"],
    ["", ""],
  ])("%s is for “%s”", (file, name) => expect(nameFrom(file)).toBe(name));
});
