import { randomUUID } from "node:crypto";
import { type Entity, type EntityOf, parseEntities } from "../../protocol";
import { syncResponse } from "../../protocol/wire";
import { expect, type Page, test } from "../../test/browser";

const base = (): string => process.env.ALM_E2E_URL ?? "";
/** A film of its own for each try, so none begins where the one before left off. */
let project = "";
let scene = "";

async function write(ops: object[]): Promise<void> {
  const answer = await fetch(`${base()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ id: randomUUID(), label: "Seed", ops }) });
  if (!answer.ok) throw new Error(await answer.text());
}
async function read(): Promise<Entity[]> {
  const answer = await fetch(`${base()}/api/sync?scope=project&project=${project}`);
  return parseEntities(syncResponse.parse(await answer.json()).entities);
}
const sceneNow = async (): Promise<EntityOf<"scene">> => {
  const found = (await read()).find((one): one is EntityOf<"scene"> & Entity => one.id === scene);
  if (!found) throw new Error("The scene is gone.");
  return found;
};

test.beforeEach(async () => {
  [project, scene] = [randomUUID(), randomUUID()];
  const beat = (id: string, order: string, speaker: string, line: string) => ({ op: "create", kind: "beat", id, projectId: project, data: { sceneId: scene, order, speaker, line, action: "", advance: { type: "frames", frames: 36 }, gapFrames: 0, alternates: [] } });
  await write([{ op: "create", kind: "project", id: project, projectId: null, data: { type: "commercial", title: "In Space", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } }]);
  await write([
    { op: "create", kind: "scene", id: scene, projectId: project, data: { order: "a0", title: "The kitchen", status: "open", action: "They stand and look at each other.", sound: "" } },
    beat(randomUUID(), "a0", "Dana", "How did it start?"),
    beat(randomUUID(), "a1", "Moe", "Badly."),
  ]);
});

/** What is on the stage: the clip in it, and how light its middle is. */
const onStage = (page: Page) =>
  page.evaluate(() => {
    const video = [...document.querySelectorAll<HTMLVideoElement>(".alm-stage-frame video")].find(({ readyState, videoWidth }) => readyState >= 2 && videoWidth > 0);
    if (!video) return undefined;
    const canvas = Object.assign(document.createElement("canvas"), { width: 16, height: 9 });
    const pen = canvas.getContext("2d");
    pen?.drawImage(video, 0, 0, 16, 9);
    const pixels = [...(pen?.getImageData(0, 0, 16, 9).data ?? [])].filter((_, index) => index % 4 !== 3);
    return { width: video.videoWidth, at: video.currentTime, range: Math.max(...pixels) - Math.min(...pixels) };
  });

test("he sees a scene in 3D, turns the camera, films it again and keeps its frames, for nothing", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${project}/rough-cut?scene=${scene}&open=scene`);
  const panel = page.getByRole("region", { name: "How the scene looks" });
  await panel.getByText("3D Previs").click();
  await expect(panel.getByRole("button", { name: "Film it again" })).toBeVisible();
  await expect.poll(() => onStage(page).then((now) => now?.width)).toBe(1280);
  expect((await onStage(page))?.range).toBeGreaterThan(40);

  // It plays and stops like anything else in the film.
  await page.keyboard.press("Escape");
  await page.goto(`${base()}/p/${project}/rough-cut?scene=${scene}&open=scene`);
  await expect.poll(() => onStage(page).then((now) => now?.width)).toBe(1280);
  const before = (await onStage(page))?.at ?? 0;
  await page.keyboard.press("Space");
  await expect.poll(async () => Math.abs(((await onStage(page))?.at ?? before) - before)).toBeGreaterThan(0.3);
  await page.keyboard.press("Space");

  const one = (await sceneNow()).data.previs;
  await panel.getByRole("radio", { name: "Close-up" }).click();
  await panel.getByRole("radio", { name: "Push in" }).click();
  await expect(panel.getByRole("status")).toContainText("The film still has the one before.");
  await panel.getByRole("button", { name: "Film it again" }).click();
  await expect.poll(async () => (await sceneNow()).data.previs?.assetId).not.toBe(one?.assetId);
  const two = (await sceneNow()).data.previs;
  expect(two?.spec.shot.framing).toMatchObject({ size: "CU", move: "pushIn" });

  await panel.getByRole("button", { name: "Use its frames as stills" }).click();
  const stills = async () => (await read())
      .flatMap((entity) => (entity.kind === "beat" ? [entity.data] : []))
      .sort((a, b) => (a.order < b.order ? -1 : 1))
      .map(({ frameAssetId }) => frameAssetId);
  await expect.poll(stills).toEqual(two?.keyframeAssetIds);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(stills).toEqual([undefined, undefined]);
  // Nobody was asked for money.
  expect((await read()).filter((entity) => entity.kind === "approval" || (entity.kind === "job" && entity.data.paid))).toEqual([]);
});

test("he checks a scene before the shoot, and it says what is missing and where to press", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${project}/rough-cut?scene=${scene}&open=scene`);
  await page.getByRole("region", { name: "How the scene looks" }).getByText("3D Previs").click();
  await expect.poll(async () => (await sceneNow()).data.previs?.keyframeAssetIds?.length).toBe(2);
  const qa = page.getByRole("region", { name: "Before the shoot" });
  await qa.getByRole("button", { name: "Check it before the shoot" }).click();
  await expect(qa.getByRole("listitem").filter({ hasText: "“The kitchen” has frames in 3D and no still yet." })).toBeVisible();
  await expect(qa.getByRole("button", { name: "Draw its stills" })).toBeEnabled();
  const before = JSON.stringify((await sceneNow()).data);
  // From the wall it is one button for all of it, which leads back here.
  await page.goto(`${base()}/p/${project}/rough-cut`);
  await page.getByRole("button", { name: "1 to see to" }).click();
  await expect(qa).toBeVisible();
  // An approved scene is only looked at.
  const { rev } = await sceneNow();
  await write([{ op: "patch", id: scene, baseRev: rev, patch: { status: "approved" } }]);
  await expect(qa.getByRole("button", { name: "Draw its stills" })).toBeDisabled();
  await expect(qa).toContainText("This scene is approved, so nothing in it changes.");
  expect(JSON.stringify({ ...(await sceneNow()).data, status: "open" })).toBe(before);
  const jobs = (await read()).flatMap((entity) => (entity.kind === "job" ? [entity.data] : []));
  expect(jobs.filter(({ type }) => type === "inspect")).toHaveLength(1);
  expect(jobs.filter(({ paid }) => paid)).toEqual([]);
});
