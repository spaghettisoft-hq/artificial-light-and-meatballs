import { expect, type Page } from "../../test/browser";
import type { EntityOf } from "../../protocol";
import { CutFilm, framesOf, hashesOf, test } from "./room";

type Cut = EntityOf<"cut">;
let film: CutFilm;

test.beforeEach(async () => {
  film = await CutFilm.find();
});

const shorts = async (of: Cut) => (await film.cuts()).filter(({ data }) => data.versionOf === of.id && data.clip);
const now = async ({ id }: Cut) => (await film.cuts()).find((each) => each.id === id) as Cut;
const panel = (page: Page) => page.getByRole("region", { name: "Shorts and clips" });
const zone = (page: Page) => page.locator(".alm-stage-frame .safe-zone");
/** Only these files, for everyone. */
async function choose(page: Page, wanted: readonly RegExp[]): Promise<void> {
  await page.locator(".export-choice").click();
  const boxes = page.getByRole("dialog", { name: "What to make" }).getByRole("checkbox");
  for (const name of wanted) if ((await boxes.filter({ hasText: name }).getAttribute("aria-checked")) !== "true") await boxes.filter({ hasText: name }).click();
  for (const text of await boxes.allInnerTexts()) if (!wanted.some((name) => name.test(text)) && (await boxes.filter({ hasText: text.split("\n")[0] ?? "" }).first().getAttribute("aria-checked")) === "true") await boxes.filter({ hasText: text.split("\n")[0] ?? "" }).first().click();
  await page.keyboard.press("Escape");
}

test("the safe zone lies over the cut on the stage, and every press goes through it", async ({ page }) => {
  await film.open(page);
  const parent = await film.freshCut(page);
  await film.go(page, "Publish");
  // The picture and the strip are the same elements from here to the end.
  await page.evaluate(() => { for (const each of [".alm-stage-picture", ".alm-strip"]) document.querySelector(each)?.setAttribute("data-was-here", ""); });
  const toggle = page.getByRole("button", { name: "9:16 safe zone" });
  await toggle.click();
  await expect(zone(page).locator(".safe-zone-mask")).toHaveCount(2);
  const [whole, crop] = [await page.locator(".alm-stage-frame").boundingBox(), await zone(page).locator(".safe-zone-crop").boundingBox()];
  if (!whole || !crop) throw new Error("There is no picture.");
  expect(crop.width / crop.height).toBeCloseTo(9 / 16, 2);
  expect(crop.x + crop.width / 2).toBeCloseTo(whole.x + whole.width / 2, 0);

  await page.getByRole("button", { name: "Another shape or length" }).click();
  await page.getByRole("menuitem", { name: "Make a 9:16" }).click();
  await expect(zone(page)).toBeVisible();
  await expect(zone(page).locator(".safe-zone-mask")).toHaveCount(0);
  const view = page.getByRole("slider", { name: "What stays in the frame" });
  const ratio = async () => {
    const at = await view.boundingBox();
    return at ? at.width / at.height : 0;
  };
  await expect.poll(ratio).toBeCloseTo(9 / 16, 1);
  const box = await view.boundingBox();
  if (!box) throw new Error("There is nothing to frame.");
  // Right through the caption zone.
  const [x, y] = [box.x + box.width / 2, box.y + box.height * 0.8];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Number(await view.getAttribute("aria-valuenow"))).toBeLessThan(50);
  await page.mouse.click(x, y);
  await expect(page.locator(".alm-stage-play").getByRole("button", { name: "Pause" })).toBeVisible();
  await page.keyboard.press("k");
  await toggle.click();
  await expect(zone(page)).toHaveCount(0);
  await expect(page.locator("[data-was-here]")).toHaveCount(2);
  expect((await now(parent)).data).toEqual(parent.data);
});

test("a Short is taken from an approved film, framed, and goes out with its captions on it", async ({ page }) => {
  // Changing from blocked to parodyPending unblocks public export and starts all 3 cuts.
  await film.decide("The Host", "parodyPending");
  await film.open(page);
  const made = await film.freshCut(page);
  await film.go(page, "Sound");
  await page.getByRole("button", { name: "1 Slow boil" }).click();
  await expect.poll(async () => (await now(made)).data.mix.activeScoreId).toBeTruthy();
  await film.patch(made.id, { status: "approved" });
  const parent = await now(made);
  await film.go(page, "Publish");

  // From one frame on the stage to another.
  await page.keyboard.press("Home");
  for (let step = 0; step < 3; step++) await page.keyboard.press("Shift+ArrowRight");
  const at = async () => (await page.locator(".alm-stage-time a, .alm-stage-time .timecode").first().innerText()).split(":").map(Number);
  const frameOf = async () => {
    const [minutes = 0, seconds = 0, frames = 0] = await at();
    return (minutes * 60 + seconds) * 24 + frames;
  };
  const from = await frameOf();
  expect(from).toBeGreaterThan(0);
  await panel(page).getByRole("button", { name: "Set start" }).click();
  for (let step = 0; step < 5; step++) await page.keyboard.press("Shift+ArrowRight");
  const last = await frameOf();
  expect(last).toBeGreaterThan(from);
  await panel(page).getByRole("button", { name: "Set end" }).click();
  await panel(page).getByRole("button", { name: "Create 9:16 Short" }).click();
  await expect.poll(async () => (await shorts(parent)).length).toBe(1);
  const [short] = await shorts(parent);
  if (!short) throw new Error("There is no Short.");
  expect(short.data).toMatchObject({ clip: { fromFrame: from, toFrame: last + 1 }, parentId: parent.id, status: "draft", format: { width: 1080, height: 1920 } });
  expect(framesOf(short)).toBe(last + 1 - from);
  await expect(page).toHaveURL(new RegExp(`cut=${short.id}`));
  await expect(panel(page).getByRole("button", { name: /^Short \d+/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".alm-stage-time")).toContainText(/^0:00:00/);

  // It is ready to be framed, and that never reaches the film.
  const view = page.getByRole("slider", { name: "What stays in the frame" });
  await view.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await now(short)).data.sections[0]).toMatchObject({ focus: { x: 0.52 } });
  expect(await now(parent)).toEqual(parent);

  await choose(page, [/^Web/, /^Captions on the picture/]);
  await page.getByRole("button", { name: /^Export/ }).click();
  const file = page.getByRole("list", { name: "Finished files" }).getByRole("link", { name: "Download 9:16" });
  await expect(file).toHaveAttribute("download", /^Eleven Minutes, Short \d+, .*, 9x16, captions\.mp4$/, { timeout: 300_000 });
  const [job] = await film.exports(short.id);
  const [assetId] = (job?.data.result?.assetIds ?? []) as string[];
  const { sha256, name } = await film.asset(assetId ?? "");
  expect(name).toContain("9x16");
  const size = page.evaluate(async (src) => {
    const video = Object.assign(document.createElement("video"), { src, preload: "metadata" });
    await new Promise((resolve, reject) => Object.assign(video, { onloadedmetadata: resolve, onerror: () => reject(new Error("It doesn’t play.")) }));
    return [video.videoWidth, video.videoHeight];
  }, `/media/${sha256}`);
  expect(await size).toEqual([1080, 1920]);
  expect(await hashesOf(sha256)).toHaveLength(last + 1 - from);
});

test("it suggests Shorts, and all cuts go out together once explicit blocks are cleared", async ({ page }) => {
  // He blocks the host on another device, so nothing with the host in it may go out.
  await film.decide("The Host", "blocked");
  await film.open(page);
  const parent = await film.freshCut(page);
  await film.go(page, "Sound");
  await page.getByRole("button", { name: "1 Slow boil" }).click();
  await expect.poll(async () => (await now(parent)).data.mix.activeScoreId).toBeTruthy();
  const { data: before } = await now(parent);
  await film.go(page, "Publish");
  await panel(page).getByRole("button", { name: "Suggest 3 Shorts" }).click();
  const suggested = page.getByRole("list", { name: "Suggested Shorts" }).getByRole("listitem");
  await expect(suggested).toHaveCount(3);
  expect(await shorts(parent)).toEqual([]);
  await suggested.nth(1).getByRole("button", { name: /^Make Short/ }).click();
  await expect.poll(async () => (await shorts(parent)).length).toBe(1);
  await page.getByRole("list", { name: "Versions of this film" }).getByRole("button", { name: "YouTube 16:9" }).click();
  // The other suggestions don't know about it, and this one says it is there.
  await panel(page).getByRole("button", { name: "Suggest 3 Shorts" }).click();
  await expect(suggested.nth(1).getByRole("button", { name: /^Open Short \d+/ })).toBeVisible();
  await suggested.nth(0).getByRole("button", { name: /^Make Short/ }).click();
  await expect.poll(async () => (await shorts(parent)).length).toBe(2);

  await page.getByRole("button", { name: "Several at once" }).click();
  const batch = page.getByRole("region", { name: "Export several cuts" });
  await expect(batch.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await choose(page, [/^Captions\n?SRT/]);
  await page.getByRole("button", { name: /^Export all 3/ }).click();
  await expect(page.getByRole("region", { name: /^Before everyone sees/ }).first()).toBeVisible();
  const cuts = [parent, ...(await shorts(parent))];
  const exported = async () => (await Promise.all(cuts.map(({ id }) => film.exports(id)))).map((jobs) => jobs.map(({ data }) => [data.status, data.input.presets, data.input.audience]));
  expect(await exported()).toEqual([[], [], []]);

  // Changing from blocked to parodyPending unblocks public export and starts all 3 cuts.
  await film.decide("The Host", "parodyPending");
  // It goes on by itself, one export for each cut.
  await expect.poll(exported, { timeout: 300_000 }).toEqual(cuts.map(() => [["succeeded", ["captions"], "public"]]));
  const files = page.getByRole("list", { name: "Finished files" }).getByRole("link", { name: /^Download Captions, SRT of/ });
  await expect(files).toHaveCount(3);
  await expect(files.first()).toHaveAttribute("aria-label", `Download Captions, SRT of ${parent.data.name}`);
  await expect(batch.getByText("Done")).toHaveCount(3);
  await page.reload();
  // What went out together is still together.
  await page.getByRole("button", { name: "Several at once" }).click();
  await expect(files).toHaveCount(3);
  expect((await now(parent)).data.sections).toEqual(before.sections);
});
