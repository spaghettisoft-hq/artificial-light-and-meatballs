import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { type Entity, type EntityOf, parseEntities } from "../../protocol";
import { syncResponse } from "../../protocol/wire";
import { expect, type Page } from "../../test/browser";
import { connect } from "../../../demo/studio.mjs";
import { test } from "./room";

const API = process.env.ALM_E2E_API ?? "http://127.0.0.1:1";
const studio = connect(API);
const PICTURES = "../../.run/cut";

const everything = async (projectId: string): Promise<Entity[]> =>
  (await Promise.all([`scope=project&project=${projectId}`, "scope=studio"].map(async (scope) => parseEntities(syncResponse.parse(await (await fetch(`${API}/api/sync?${scope}`)).json()).entities)))).flat();
const all = async <K extends Entity["kind"]>(projectId: string, kind: K): Promise<EntityOf<K>[]> => (await everything(projectId)).filter((one) => one.kind === kind && one.projectId === projectId) as unknown as EntityOf<K>[];

/** A film of one take, with a red box on it, and a cut that shows it. */
async function bringTake(title: string, status: "draft" | "approved"): Promise<{ projectId: string; assetId: string; cutId: string }> {
  const folder = await mkdtemp(join(tmpdir(), "alm-effects-"));
  const file = join(folder, "take.mp4");
  const box = "color=0x506070:s=1280x720:r=24:d=3,drawbox=x=360:y=200:w=480:h=300:color=0xc8281e:t=fill,noise=alls=6:allf=t";
  await promisify(execFile)("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", box, "-f", "lavfi", "-i", "sine=d=3", "-pix_fmt", "yuv420p", "-c:a", "aac", file]);
  const [projectId, sceneId, shotId, cutId] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const create = (kind: string, id: string, data: object, project: string | null = projectId) => ({ op: "create", kind, id, projectId: project, data });
  await studio.change("Start", [create("project", projectId, { type: "commercial", title, stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, null)]);
  const assetId = await studio.upload(new Uint8Array(await readFile(file)), { name: `${title}.mp4`, mime: "video/mp4", rights: "cleared", origin: "generated", projectId });
  await rm(folder, { recursive: true });
  await expect.poll(async () => (await studio.studio()).some((each) => each.id === assetId && each.kind === "asset" && each.data.derived.strip !== undefined), { timeout: 90_000 }).toBe(true);
  const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "A box", params: {}, referenceAssetIds: [] };
  await studio.change("Import", [
    create("scene", sceneId, { order: "a0", title: "The box", status: "open", action: "A box stands there.", sound: "" }),
    create("shot", shotId, { sceneId, order: "a0", beatIds: [], title: "The box", camera: "", prompt: "A box", characterIds: [], params: {}, frames: 72 }),
    create("take", crypto.randomUUID(), { shotId, number: 1, assetId, recipe, status: "ready" }),
    create("cut", cutId, { name: "Cut 01", number: 1, status, sections: [{ id: "box", type: "clip", assetId, in: 0, frames: 72, fit: "cover", muted: true, sceneId }], mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -14 }, format: { width: 1280, height: 720, fps: 24 }, basis: {} }),
  ]);
  return { projectId, assetId, cutId };
}

async function openEffects(page: Page, projectId: string) {
  await page.addInitScript(() => {
    sessionStorage.setItem("alm.launched", "1");
    sessionStorage.setItem("alm.open", "1");
  });
  await page.goto(`${process.env.ALM_E2E_URL}/p/${projectId}/edit`);
  await expect(page.locator(".alm-strip")).toBeVisible();
  await page.getByRole("button", { name: "Fix with Code ($0)" }).click();
  const drawer = page.getByRole("complementary", { name: "Fix clip here" });
  await expect(drawer).toBeVisible();
  return drawer;
}
/** The middle of the picture in the drawer, as red, green and blue. */
const middleOf = (page: Page): Promise<number[]> =>
  page.locator(".fx-stage canvas").evaluate((canvas: HTMLCanvasElement) => [...(canvas.getContext("2d")?.getImageData(canvas.width * 0.4, canvas.height * 0.5, 1, 1).data ?? [])].slice(0, 3));
const shownIn = ({ data }: EntityOf<"cut">): string | undefined => {
  const [section] = data.sections;
  return section && section.type !== "card" ? section.assetId : undefined;
};

test("a color that is off is put right on this computer, and undo takes it back", async ({ page, browserName }) => {
  const { projectId, assetId, cutId } = await bringTake(`Red ${browserName}`, "draft");
  const drawer = await openEffects(page, projectId);
  await expect.poll(async () => (await middleOf(page))[0]).toBeGreaterThan(150);
  await drawer.getByRole("button", { name: "Color swap" }).click();
  // He sees it before anything is made.
  await expect.poll(async () => ((await middleOf(page))[2] ?? 0) - ((await middleOf(page))[0] ?? 0)).toBeGreaterThan(60);
  await page.screenshot({ path: `${PICTURES}/effects-${browserName}.png` });
  await drawer.getByRole("slider", { name: "Before and after" }).fill("10");
  await expect.poll(async () => (await middleOf(page))[0]).toBeGreaterThan(150);

  await drawer.getByRole("button", { name: "Apply as New Version ($0)" }).click();
  await expect.poll(async () => shownIn((await all(projectId, "cut"))[0] as EntityOf<"cut">), { timeout: 120_000 }).not.toBe(assetId);
  // The effects were for that clip, so they close with it.
  await expect(drawer).toHaveCount(0);
  const takes = (await all(projectId, "take")).sort((a, b) => a.data.number - b.data.number);
  const [cut] = await all(projectId, "cut");
  expect(takes.map(({ data }) => [data.number, data.assetId])).toEqual([[1, assetId], [2, cut && shownIn(cut)]]);
  expect((await all(projectId, "job")).filter(({ data }) => data.paid || data.type === "quote")).toEqual([]);
  expect((await all(projectId, "approval"))).toEqual([]);
  await expect(page.getByRole("list", { name: "Takes of this shot" }).getByRole("button")).toHaveCount(2);
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${PICTURES}/effects-applied-${browserName}.png` });

  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => shownIn((await all(projectId, "cut")).find(({ id }) => id === cutId) as EntityOf<"cut">)).toBe(assetId);
});

test("an approved cut goes on in a new version, and a wipe to look at is in neither", async ({ page, browserName }) => {
  const { projectId, assetId, cutId } = await bringTake(`Approved ${browserName}`, "approved");
  const before = (await all(projectId, "cut"))[0]?.data;
  const drawer = await openEffects(page, projectId);
  await drawer.getByRole("button", { name: "Bloom" }).click();
  await drawer.getByRole("button", { name: "Export split-wipe" }).click();
  await expect(drawer.getByLabel("The clip to look at")).toBeVisible({ timeout: 120_000 });
  expect(await all(projectId, "cut")).toHaveLength(1);
  expect(await all(projectId, "take")).toHaveLength(1);
  await drawer.getByRole("button", { name: "Apply as New Version ($0)" }).click();
  await expect.poll(async () => (await all(projectId, "cut")).length, { timeout: 120_000 }).toBe(2);
  const cuts = await all(projectId, "cut");
  expect(cuts.find(({ id }) => id === cutId)?.data).toEqual(before);
  const next = cuts.find(({ id }) => id !== cutId) as EntityOf<"cut">;
  expect([next.data.parentId, next.data.status]).toEqual([cutId, "draft"]);
  expect(shownIn(next)).not.toBe(assetId);
});

for (const [width, height] of [[390, 844], [834, 1112], [1200, 800], [1728, 1000]] as const) {
  test(`the effects fit on a screen ${width} wide`, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "One browser is enough for the layout.");
    const { projectId } = await bringTake(`Wide ${width}`, "draft");
    const drawer = await openEffects(page, projectId);
    // A phone has no Picture in Edit, and opens the same drawer from a take in Produce.
    await page.setViewportSize({ width, height });
    for (const name of ["Logo repair", "Soft steam"]) await drawer.getByRole("button", { name, exact: true }).click();
    await expect(drawer.getByRole("button", { name: "Bottom right of where it is" })).toBeVisible();
    await expect.poll(async () => (await middleOf(page))[0]).toBeGreaterThan(60);
    const apply = drawer.getByRole("button", { name: "Apply as New Version ($0)" });
    await expect(apply).toBeInViewport({ ratio: 1 });
    const { scrollWidth, clientWidth } = await drawer.evaluate((element) => ({ scrollWidth: element.scrollWidth, clientWidth: element.clientWidth }));
    expect(scrollWidth).toBe(clientWidth);
    await page.screenshot({ path: `${PICTURES}/effects-${width}.png` });
    await drawer.getByRole("button", { name: "Your own shader" }).click();
    await drawer.getByRole("textbox", { name: "The shader, in WGSL" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${PICTURES}/effects-shader-${width}.png` });
  });
}
