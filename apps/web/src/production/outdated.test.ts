// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Author, DataOf, Kind, Recipe } from "../protocol";
import type { Store } from "../store";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { stillRecipe } from "./drawing";
import { isOutdated } from "./outdated";
import { hasCutPictures, recipeFor } from "./recipe";

// Cutting a picture takes a real browser.
vi.mock("./guide", () => ({ framingsOf: async () => ({ start: "first-cut", end: "last-cut" }) }));

const OWNER: Author = { type: "owner", name: "Director" };
const AGENT: Author = { type: "agent", name: "Crew" };
let store: Store;
let studio: FakeStudio;

const picture = (name: string): DataOf<"asset"> => ({ sha256: name, name, mime: "image/webp", bytes: 1, media: "image", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {} });

async function add<K extends Kind>(kind: K, id: string, data: DataOf<K>, author = AGENT): Promise<void> {
  const response = await studio.write({ label: "Work", ops: [{ op: "create", kind, id, projectId: kind === "asset" ? null : PROJECT, data }] }, author);
  expect(response.ok).toBe(true);
  await vi.waitFor(() => expect(store.get(kind, id)).toBeTruthy());
}
async function patch(kind: Kind, id: string, fields: Record<string, unknown>): Promise<void> {
  await studio.write({ label: "Work", ops: [{ op: "patch", id, baseRev: studio.entities.get(id)?.rev ?? 0, patch: fields }] });
  await vi.waitFor(() => expect(store.get(kind, id)?.data).toMatchObject(fields));
}
const later = () => new Promise((resolve) => setTimeout(resolve, 5));
const shot = () => store.get("shot", "shot") ?? expect.fail("No shot.");
const isOld = () => isOutdated(store, store.get("approval", "request") ?? expect.fail("No request."));

/** A price for this recipe, and a request to buy with it that nobody answered yet. */
async function ask(recipe: Recipe, author = OWNER): Promise<void> {
  await later();
  await add("job", "quote", { type: "quote", input: { items: [{ shotId: "shot", recipe }] }, status: "succeeded", attempt: 1, result: { centicredits: [47] } });
  await add("approval", "request", { provider: "higgsfield", shotIds: ["shot"], capCenticredits: 47, basis: "", status: "requested", expiresAt: "2099-01-01T00:00:00Z", reservedCenticredits: 0, spentCenticredits: 0, reason: "" }, author);
  await add("job", "work", {
    type: "generate", status: "queued", attempt: 0, input: { quoteId: "quote", shotId: "shot", takeId: "bought", recipe: { ...recipe, costCenticredits: 47 } },
    paid: { provider: "higgsfield", model: recipe.model, approvalId: "request", quoteCenticredits: 47, reservedCenticredits: 0, state: "quoted" },
  });
  await later();
}

beforeEach(async () => {
  const move = { from: { x: 0, y: 0, w: 1, h: 1 }, to: { x: 0.2, y: 0.2, w: 0.5, h: 0.5 } };
  ({ store, studio } = await openFilm([{ id: "s1", action: "Karen waits", beats: [{ id: "b1", speaker: "Karen", line: "Nobody touched it.", move, advance: { type: "frames", frames: 72 } }] }]));
  for (const id of ["photo", "other-photo", "old-drawing", "new-drawing"]) await add("asset", id, picture(id));
  await add("character", "karen", { name: "Karen", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["photo"], likeness: "fictional" });
  await add("shot", "shot", { sceneId: "s1", order: "a0", beatIds: ["b1"], title: "", camera: "", prompt: "", characterIds: ["karen"], params: {}, frames: 72 });
  await add("take", "drawing", { shotId: "shot", number: 1, assetId: "old-drawing", recipe: stillRecipe(store, shot()), status: "ready" });
});
afterEach(() => store.close());

describe("a request for a paid drawing", () => {
  for (const author of [OWNER, AGENT]) {
    it(`is outdated once somebody in it has another photo, though the words are the same (${author.type})`, async () => {
      const priced = stillRecipe(store, shot(), "paid");
      expect(priced.referenceAssetIds).toContain("photo");
      await ask(priced, author);
      expect(isOld()).toBe(false);

      await patch("character", "karen", { referenceAssetIds: ["other-photo"] });
      expect(stillRecipe(store, shot(), "paid").prompt).toBe(priced.prompt);
      expect(isOld()).toBe(true);
    });
  }

  it("holds when another drawing of the scene arrives, which it isn't made from", async () => {
    await ask(stillRecipe(store, shot(), "paid"));
    await add("take", "next", { shotId: "shot", number: 2, assetId: "new-drawing", recipe: stillRecipe(store, shot()), status: "ready" });
    expect(isOld()).toBe(false);
  });
});

describe("a request for a clip with a camera move", () => {
  it("is outdated once a new drawing is there, which its first and last picture weren't cut from", async () => {
    // It was on its way when the price came, and the file is older than the price.
    await add("take", "next", { shotId: "shot", number: 2, recipe: stillRecipe(store, shot()), status: "waiting" });
    const priced = await recipeFor(store, shot());
    expect(hasCutPictures(store, shot())).toBe(true);
    expect(priced.referenceAssetIds).toContain("first-cut");
    await ask(priced);
    expect(isOld()).toBe(false);

    const times = () => (["shot", "scene", "beat"] as const).map((kind) => store.list(kind, PROJECT).map(({ updatedAt }) => updatedAt));
    const before = times();
    await patch("take", "next", { assetId: "new-drawing", status: "ready" });
    expect(times()).toEqual(before);
    expect(isOld()).toBe(true);
  });
});
