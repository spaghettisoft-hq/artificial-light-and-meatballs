// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newId } from "../protocol";
import { Api, Store } from "../store";
import { productsOf } from "../products/products";
import { FakeStudio } from "../test/studio";
import { grounds, luminance, readHex } from "./ink";
import { openForEdit, pin, pinnedTo, rename, versionsOf } from "./versions";

let store: Store;
const kit = { name: "Al Dente", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "Warm", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
const project = { type: "commercial", title: "Lunch", stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false };

beforeEach(async () => {
  const studio = new FakeStudio();
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "brand", id: "v1", projectId: null, data: kit },
      { op: "create", kind: "project", id: "lunch", projectId: null, data: { ...project, brandId: "v1" } },
    ],
  });
  store = await Store.open({ database: `brands-${newId()}`, api: new Api(studio.fetch) });
  store.start();
  await vi.waitFor(() => expect(store.get("brand", "v1")).toBeDefined());
});

afterEach(() => store.close());

const brandOf = (id: string) => store.get("project", id)?.data.brandId;

it("leaves a film on the version it is pinned to, and starts the next one once", () => {
  const next = openForEdit(store, "v1", { voice: "Warmer" });
  expect(next).not.toBe("v1");
  expect(store.get("brand", "v1")?.data.voice).toBe("Warm");
  expect(store.get("brand", next)?.data).toMatchObject({ voice: "Warmer", version: 2 });
  expect(brandOf("lunch")).toBe("v1");
  // Nothing depends on version 2 yet, so it takes the next edit itself.
  expect(openForEdit(store, next, { voice: "Warmest" })).toBe(next);
  expect(productsOf(store).map(({ kit }) => kit.id)).toEqual([next]);
});

it("moves a film up, and undoes that", () => {
  const next = store.get("brand", openForEdit(store, "v1", { fonts: ["Anton"] }));
  if (!next) throw new Error("There is a version 2.");
  pin(store, "lunch", next);
  expect(pinnedTo(store, next.id)).toHaveLength(1);
  store.undo();
  expect(brandOf("lunch")).toBe("v1");
});

it("renames every version, so they stay one kit", () => {
  const next = store.get("brand", openForEdit(store, "v1", { fonts: ["Anton"] }));
  if (!next) throw new Error("There is a version 2.");
  rename(store, next, "Al Forno");
  const first = store.get("brand", "v1");
  expect(first && versionsOf(store, first).map(({ data }) => [data.name, data.version])).toEqual([["Al Forno", 2], ["Al Forno", 1]]);
});

it("reads colors as people write them", () => {
  expect(readHex("f54")).toBe("#FF5544");
  expect(readHex(" #0f2325 ")).toBe("#0F2325");
  expect(readHex("orange")).toBeNull();
  expect(luminance("#ffffff")).toBeCloseTo(1);
  expect(grounds([{ name: "a", hex: "#C0422C" }, { name: "b", hex: "#FBF6EA" }, { name: "c", hex: "#0F2325" }])).toEqual(["#FBF6EA", "#0F2325"]);
});
