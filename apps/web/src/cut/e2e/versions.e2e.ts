import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Page } from "../../test/browser";
import type { EntityOf } from "../../protocol";
import { CutFilm, framesOf, test } from "./room";

let film: CutFilm;

test.beforeEach(async () => {
  film = await CutFilm.find();
});

type Cut = EntityOf<"cut">;
const row = (page: Page) => page.getByRole("list", { name: "Versions of this film" });
const show = (page: Page, label: string) => row(page).getByRole("button", { name: label, exact: true }).click();

/** Makes one with the button that is always there, and returns it once the studio has it. */
async function make(page: Page, title: string, of: Cut): Promise<Cut> {
  const before = new Set((await film.cuts()).map(({ id }) => id));
  await page.getByRole("button", { name: "Another shape or length" }).click();
  await page.getByRole("menu", { name: "Another shape or length" }).getByText(title, { exact: true }).click();
  const added = async () => (await film.cuts()).find(({ id, data }) => !before.has(id) && data.versionOf === of.id);
  await expect.poll(added).toBeDefined();
  return (await added()) as Cut;
}
const now = async ({ id }: Cut) => (await film.cuts()).find((each) => each.id === id) as Cut;

test("a new cut has only a button, and a 60 keeps the scenes that tell the story", async ({ page }) => {
  await film.open(page);
  const parent = await film.freshCut(page);
  await film.go(page, "Publish");
  await expect(row(page)).toHaveCount(0);
  const made = await make(page, "Make a 60", parent);
  await expect(row(page).getByRole("button")).toHaveText(["YouTube 16:9", "60s"]);
  expect(made.data).toMatchObject({ targetFrames: 1440, parentId: parent.id, name: `${parent.data.name}, 60 seconds` });
  expect(framesOf(made)).toBeLessThanOrEqual(60 * 24);
  expect(framesOf(made)).toBeGreaterThan(50 * 24);
  expect(made.data.sections[0]?.sceneId).toBe(parent.data.sections[0]?.sceneId);
  expect(made.data.sections.at(-1)?.id).toBe(parent.data.sections.at(-1)?.id);

  const scenes = page.getByRole("region", { name: "Scenes in this version" });
  const [out] = await scenes.getByRole("checkbox", { checked: false }).all();
  if (!out) throw new Error("Every scene fits.");
  const title = (await out.innerText()).split("\n")[0] ?? "";
  const scene = scenes.getByRole("checkbox", { name: title });
  await scene.click();
  await expect(scene).toBeChecked();
  await expect.poll(async () => framesOf(await now(made))).toBeGreaterThan(framesOf(made));
  await scene.click();
  await expect.poll(async () => framesOf(await now(made))).toBe(framesOf(made));

  // The one that goes out: short and upright.
  const both = await make(page, "Make a 9:16", parent);
  expect(both.data).toMatchObject({ targetFrames: 1440, format: { width: 1080, height: 1920 } });
  await expect(row(page).getByRole("button")).toHaveText(["YouTube 16:9", "60s", "60s 9:16"]);
});

test("a 9:16 is framed by hand while it plays, and takes what is new in its film", async ({ page }) => {
  await film.open(page);
  const parent = await film.freshCut(page);
  await film.go(page, "Publish");
  const tall = await make(page, "Make a 9:16", parent);
  const view = page.getByRole("slider", { name: "What stays in the frame" });
  const ratio = async () => {
    const at = await view.boundingBox();
    return at ? at.width / at.height : 0;
  };
  await expect.poll(ratio).toBeCloseTo(9 / 16, 1);
  const box = await view.boundingBox();
  if (!box) throw new Error("There is nothing to frame.");

  const playing = page.locator(".alm-stage-play").getByRole("button", { name: "Pause" });
  await page.keyboard.press("Home");
  await page.keyboard.press("Space");
  await expect(playing).toBeVisible();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 90, y, { steps: 8 });
  await page.mouse.up();
  await expect(playing).toBeVisible();
  await page.keyboard.press("k");
  const focusOf = async () => {
    const [first] = (await now(tall)).data.sections;
    return first?.type === "still" ? first.focus?.x : undefined;
  };
  await expect.poll(focusOf).toBeLessThan(0.45);
  const framed = await focusOf();

  // He calls it what he likes, and signs it off. It is still the 9:16 of this film.
  await film.patch(tall.id, { name: "The one for Instagram" });
  await film.patch(tall.id, { status: "approved" });
  await expect(page.locator(".cut-name")).toContainText("The one for Instagram");
  await show(page, "YouTube 16:9");
  await expect(page.locator(".cut-name")).toContainText(parent.data.name);
  // The timing is Edit's, and the version hears about it in Publish.
  await film.go(page, "Edit");
  await page.waitForTimeout(700);
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("]");
  await expect.poll(async () => (await now(parent)).data.sections[0]?.frames).toBe(49);
  await page.keyboard.press("k");

  await film.go(page, "Publish");
  await show(page, "Shorts / TikTok / Reels 9:16");
  const news = page.getByText(`${parent.data.name} has something new: The kitchen.`);
  await expect(news).toBeVisible();
  await expect(page.getByRole("button", { name: "Leave this one" })).toHaveCount(0);
  await page.getByRole("button", { name: "Take it" }).click();
  await expect(news).toBeHidden();
  const next = async () => (await film.cuts()).find(({ data }) => data.parentId === tall.id);
  await expect.poll(async () => (await next())?.data.sections[0]?.frames).toBe(49);
  expect((await next())?.data).toMatchObject({ versionOf: parent.id, name: "The one for Instagram", status: "draft" });
  expect((await next())?.data.sections[0]).toMatchObject({ focus: { x: framed } });
  expect((await now(tall)).data).toMatchObject({ status: "approved" });
  expect((await now(tall)).data.sections[0]?.frames).toBe(tall.data.sections[0]?.frames);
  await expect(row(page).getByRole("button")).toHaveText(["YouTube 16:9", "Shorts / TikTok / Reels 9:16"]);
});

test("a version has the change he made a moment before, and is framed with the keyboard too", async ({ page }) => {
  await film.open(page);
  const parent = await film.freshCut(page);
  await film.go(page, "Sound");
  const fader = page.getByRole("slider", { name: "Music level" });
  await fader.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  const level = await fader.inputValue();
  // No pause here: the fader is not saved yet.
  await film.go(page, "Publish");
  await page.getByRole("button", { name: "Another shape or length" }).click();
  await page.getByRole("menuitem", { name: "Make a 9:16" }).click();
  const tall = async () => (await film.cuts()).find(({ data }) => data.versionOf === parent.id);
  await expect.poll(async () => (await tall())?.data.mix.tracks.find(({ id }) => id === "score")?.gainDb).toBe(Number(level));
  await expect(page.getByText(/has something new/)).toHaveCount(0);

  const view = page.getByRole("slider", { name: "What stays in the frame" });
  const at = await page.locator(".alm-stage-time").innerText();
  await view.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect.poll(async () => (await tall())?.data.sections[0]).toMatchObject({ focus: { x: 0.62, y: 0.5 } });
  await page.keyboard.press("Home");
  await expect(view).toHaveAttribute("aria-valuenow", "0");
  expect(await page.locator(".alm-stage-time").innerText()).toBe(at);
  // After a drag with the mouse the arrows are the film's again.
  const box = await view.boundingBox();
  if (!box) throw new Error("There is nothing to frame.");
  await page.mouse.move(box.x + 50, box.y + 50);
  await page.mouse.down();
  await page.mouse.move(box.x + 20, box.y + 50, { steps: 4 });
  await page.mouse.up();
  const framed = await view.getAttribute("aria-valuenow");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator(".alm-stage-time")).not.toHaveText(at);
  expect(await view.getAttribute("aria-valuenow")).toBe(framed);
});

test("a 9:16 goes out with captions on it, under a name that he would type", async ({ page }) => {
  await film.decide("The Host", "parodySigned");
  await film.open(page);
  const parent = await film.freshCut(page);
  await film.go(page, "Publish");
  await make(page, "Make a 15", parent);
  await make(page, "Make a 9:16", parent);
  await film.go(page, "Edit");
  await film.go(page, "Sound");
  await page.getByRole("button", { name: "1 Slow boil" }).click();
  await film.go(page, "Publish");
  const choice = page.locator(".export-choice");
  await choice.click();
  const box = (name: RegExp) => page.getByRole("checkbox", { name });
  await expect(box(/^Square 1:1/)).toBeVisible();
  await expect(box(/^Shorts \/ TikTok \/ Reels 9:16/)).toHaveCount(0);
  await box(/^Captions on the picture/).click();
  for (const name of [/^Master/, /^Captions SRT/]) if ((await box(name).getAttribute("aria-checked")) === "true") await box(name).click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^Export/ }).click();
  const file = page.getByRole("list", { name: "Finished files" }).getByRole("link", { name: /^Download/ });
  await expect(file).toHaveAttribute("download", "Eleven Minutes, 15 seconds, 9x16, captions.mp4", { timeout: 300_000 });
});

test("a page for guests comes from an approved cut only", async ({ page, browserName }) => {
  await film.decide("The Host", "parodySigned");
  await film.open(page);
  const cut = await film.freshCut(page);
  await film.go(page, "Sound");
  await page.getByRole("button", { name: "1 Slow boil" }).click();
  await film.go(page, "Publish");
  const choice = page.locator(".export-choice");
  const box = (name: RegExp) => page.getByRole("checkbox", { name });
  await choice.click();
  await expect(box(/^Poster/)).toBeVisible();
  await expect(box(/^Guest page/)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await film.patch(cut.id, { status: "approved" });
  await choice.click();
  await box(/^Guest page/).click();
  for (const name of [/^Master/, /^Web/, /^Captions SRT/]) if ((await box(name).getAttribute("aria-checked")) === "true") await box(name).click();
  await page.keyboard.press("Escape");
  await expect(choice).toHaveText(`A page for guests of ${cut.data.name}`);
  await page.getByRole("button", { name: /^Export/ }).click();
  const file = page.getByRole("list", { name: "Finished files" }).getByRole("link", { name: "Download Guest page" });
  await expect(file).toHaveAttribute("download", "Eleven Minutes, guest page.zip", { timeout: 300_000 });

  // Review names it right after an approval. One press makes it, and what he usually makes stays as it was.
  await choice.click();
  await box(/^Web/).click();
  await box(/^Guest page/).click();
  await page.keyboard.press("Escape");
  await film.go(page, "Edit");
  await film.go(page, "Review");
  await page.getByRole("link", { name: "Make a page for guests" }).click();
  await expect.poll(async () => (await film.exports(cut.id)).map(({ data }) => [data.status, data.input.presets]), { timeout: 300_000 }).toEqual([["succeeded", [expect.stringMatching(/^page@/)]], ["succeeded", ["page"]]]);
  await expect(page).not.toHaveURL(/open=/);
  await expect(file).toHaveAttribute("download", "Eleven Minutes, guest page.zip");
  await expect(choice).toHaveText(`A web version of ${cut.data.name}`);

  // A guest unpacks it and double-clicks the page. Chrome is the strict one about files on a disk. Playwright's
  // WebKit takes a quarter of a minute to open any of them on these Macs, and sometimes never does.
  if (browserName !== "chromium") return;
  const [download] = await Promise.all([page.waitForEvent("download"), file.click()]);
  const folder = await mkdtemp(join(tmpdir(), "alm-guest-"));
  try {
    execFileSync("unzip", ["-q", await download.path(), "-d", folder]);
    await page.goto(pathToFileURL(join(folder, "index.html")).href);
    const [first] = cut.data.captions ?? [];
    if (!first) throw new Error("Somebody speaks in the demo.");
    const player = page.locator("video");
    const cues = () => player.evaluate((video: HTMLVideoElement) => {
      const [track] = video.textTracks;
      if (track) track.mode = "showing";
      return track?.cues?.length ?? 0;
    });
    await expect.poll(cues).toBe(cut.data.captions?.length);
    const at = first.at / cut.data.format.fps;
    await player.evaluate((video: HTMLVideoElement, start) => {
      video.muted = true;
      video.currentTime = start;
      void video.play();
    }, at);
    const seen = () => player.evaluate((video: HTMLVideoElement, start) => ({
      moves: video.currentTime > start + 0.3, width: video.videoWidth, hasPicture: video.getVideoPlaybackQuality().totalVideoFrames > 0,
      words: Array.from(video.textTracks[0]?.activeCues ?? [], (cue) => (cue as VTTCue).text),
    }), at);
    await expect.poll(seen).toEqual({ moves: true, width: 1920, hasPicture: true, words: [first.text] });
    expect((await readdir(folder)).sort()).toEqual(["film.mp4", "index.html", "poster.jpg"]);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
