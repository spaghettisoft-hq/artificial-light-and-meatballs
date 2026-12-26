import { createHash, randomUUID } from "node:crypto";
import { expect, type Page, test } from "../src/test/browser";
import { type Entity, newId, parseEntities } from "../src/protocol";
import { base } from "./studio";
import { takeTurns } from "./turn";

/*
 * What a cover says about a film that the studio writes and draws by itself. This test is the worker. It only
 * takes `write` jobs, and whoever else starts one takes turns with it.
 */

/** Two by two pixels of red. */
const RED = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==", "base64");

async function post(path: string, body: unknown): Promise<Response> {
  const response = await fetch(base() + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response;
}

async function picture(): Promise<string> {
  const start = (await (await post("/api/uploads", { sha256: createHash("sha256").update(RED).digest("hex"), bytes: RED.length, name: "red.png", mime: "image/png", workspace: "studio", rights: "cleared" })).json()) as { assetId?: string; uploadId: string };
  if (start.assetId) return start.assetId;
  const done = await fetch(`${base()}/api/uploads/${start.uploadId}`, { method: "PATCH", headers: { "X-ALM": "1", "Upload-Offset": "0" }, body: RED });
  return ((await done.json()) as { assetId: string }).assetId;
}

/** A film with two drawn scenes, and a run that is still at it. */
async function film(): Promise<{ id: string; title: string; shelf: string; first: string; finish: () => Promise<void> }> {
  const [id, brandId, first, second, assetId] = [randomUUID(), randomUUID(), newId(), newId(), await picture()];
  const title = `Away ${id.slice(0, 6)}`;
  const create = (kind: string, own: string, projectId: string | null, data: object) => ({ op: "create", kind, id: own, projectId, data });
  // Home shows seven films, and other tests make theirs at the same time. A product has only its own.
  const kit = { name: `Rain ${title}`, version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
  await post("/api/changes", { id: randomUUID(), label: "Seed", ops: [create("brand", brandId, null, kit)] });
  await post("/api/changes", { id: randomUUID(), label: "Seed", ops: [create("project", id, null, { type: "commercial", title, idea: "Two scenes.", stage: "board", brandId, workspace: "studio", fps: 24, aspect: "16:9", archived: false })] });
  await post("/api/changes", {
    id: randomUUID(),
    label: "Seed",
    ops: [first, second].flatMap((scene, index) => {
      const beat = newId();
      return [
        create("scene", scene, id, { order: `a${index}`, title: `Scene ${index + 1}`, status: "open", action: "Rain.", sound: "", frameAssetId: assetId }),
        create("beat", beat, id, { sceneId: scene, order: "a0", line: "It never stops, does it?", action: "", advance: { type: "frames", frames: 72 }, gapFrames: 0, alternates: [] }),
        create("shot", newId(), id, { sceneId: scene, order: "a0", beatIds: [beat], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 72 }),
      ];
    }),
  });
  const job = newId();
  await post("/api/jobs", { id: job, type: "write", projectId: id, input: { from: "idea", run: randomUUID() } });
  const finish = async () => {
    // One that an earlier run of these tests left behind can be first in line.
    for (let isMine = false; !isMine; ) {
      const claimed = (await (await post("/api/worker/claim", { worker: "Test", types: ["write"] })).json()) as { lease: string; job: { id: string } };
      await post(`/api/worker/jobs/${claimed.job.id}`, { lease: claimed.lease, status: "succeeded", result: { sceneIds: [], shotIds: [] } });
      isMine = claimed.job.id === job;
    }
  };
  return { id, title, shelf: `${base()}/products/${brandId}`, first, finish };
}

async function show(page: Page, address: string): Promise<void> {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(address);
}

takeTurns();

test("a film says when it is ready, one press plays it from the start, and then it is no news", async ({ page }) => {
  const { id, title, shelf, first, finish } = await film();
  await show(page, shelf);
  const cover = page.locator("article.cover", { hasText: title });
  await expect(cover.getByText("Writing", { exact: true })).toBeVisible();
  await finish();
  const watch = page.getByRole("button", { name: `Watch ${title}` });
  await expect(watch).toHaveText("Ready to watch");
  await watch.click();
  await expect(page).toHaveURL(new RegExp(`/p/${id}/rough-cut\\?scene=${first}.*open=scene`));
  await expect(page.getByRole("button", { name: "Pause" }).first()).toBeVisible();
  // It is on its way, and not only marked as playing.
  await expect(page).not.toHaveURL(new RegExp(`scene=${first}`), { timeout: 15_000 });
  await page.goto(shelf);
  await expect(cover.getByText("Rough Cut", { exact: true })).toBeVisible();
  await expect(watch).toHaveCount(0);
});

test("a film he had open when it was done is no news", async ({ page }) => {
  const { id, title, shelf, finish } = await film();
  await show(page, `${base()}/p/${id}/rough-cut`);
  await expect(page.getByText("Scene 2").first()).toBeVisible();
  await finish();
  await expect.poll(async () => {
    const response = await fetch(`${base()}/api/sync?scope=project&project=${id}&since=1`);
    return parseEntities(((await response.json()) as { entities: Entity[] }).entities).flatMap((one) => (one.kind === "project" ? [one.data.seenAt] : []));
  }).toEqual([expect.any(String)]);
  await page.goto(shelf);
  await expect(page.locator("article.cover", { hasText: title }).getByText("Rough Cut", { exact: true })).toBeVisible();
});

test("what he opens on the Mac is no news on the phone in his hand", async ({ page, browser }) => {
  const { id, title, shelf, finish } = await film();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await context.newPage();
  await show(phone, shelf);
  await finish();
  const watch = phone.getByRole("button", { name: `Watch ${title}` });
  await expect(watch).toBeVisible();
  await show(page, `${base()}/p/${id}/rough-cut`);
  // It hears about it by itself.
  await expect(watch).toHaveCount(0);
  await expect(phone.locator("article.cover", { hasText: title }).getByText("Rough Cut", { exact: true })).toBeVisible();
  // A new device never had it as news.
  const other = await (await browser.newContext()).newPage();
  await show(other, shelf);
  await expect(other.locator("article.cover", { hasText: title }).getByText("Rough Cut", { exact: true })).toBeVisible();
  await other.context().close();
  // Looking isn't work he did, so there is nothing to undo.
  await page.keyboard.press("ControlOrMeta+z");
  await expect(watch).toHaveCount(0);
  await context.close();
});
