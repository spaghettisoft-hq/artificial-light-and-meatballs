import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, type Page } from "../../test/browser";
import { connect } from "../../../demo/studio.mjs";
import { test } from "./room";

const studio = connect(process.env.ALM_E2E_API ?? "http://127.0.0.1:1");

/** A finished film of one clip, as an import brings it in. Its worker copies are ready when this returns. */
async function bringFilm(title: string, look: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "alm-opening-"));
  const file = join(folder, "film.mp4");
  await promisify(execFile)("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", `testsrc2=size=1280x720:rate=24:duration=3${look}`, "-pix_fmt", "yuv420p", file]);
  const projectId = crypto.randomUUID();
  const data = { type: "commercial", title, stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
  await studio.change("Start", [{ op: "create", kind: "project", id: projectId, projectId: null, data }]);
  const assetId = await studio.upload(new Uint8Array(await readFile(file)), { name: `${title}.mp4`, mime: "video/mp4", rights: "cleared", projectId });
  await rm(folder, { recursive: true });
  const isReady = async () => (await studio.studio()).some((each) => each.id === assetId && each.kind === "asset" && each.data.derived.strip !== undefined);
  await expect.poll(isReady, { timeout: 90_000 }).toBe(true);
  const sections = [{ id: "a", type: "clip", assetId, in: 0, frames: 72, fit: "cover", muted: true }];
  const mix = { tracks: [], scores: [], duckDb: -12, targetLufs: -14 };
  await studio.change("Import", [{ op: "create", kind: "cut", id: crypto.randomUUID(), projectId, data: { name: "Cut 01", number: 1, status: "draft", sections, mix, format: { width: 1920, height: 1080, fps: 24 }, basis: {} } }]);
  return projectId;
}

async function open(page: Page, projectId: string): Promise<void> {
  await page.addInitScript(() => {
    sessionStorage.setItem("alm.launched", "1");
    sessionStorage.setItem("alm.open", "1");
  });
  await page.goto(`${process.env.ALM_E2E_URL}/p/${projectId}/edit`);
  await expect(page.locator(".alm-strip")).toBeVisible();
}

test("a film that fades in from black opens on a picture, and plays from its real start", async ({ page, browserName }) => {
  await open(page, await bringFilm(`Fade ${browserName}`, ",fade=in:0:36"));
  const later = page.locator(".cut-opening");
  await expect(later).toBeVisible();
  await page.waitForTimeout(800);
  await page.screenshot({ path: `../../.run/cut/opening-${browserName}.png` });
  await page.keyboard.press("Space");
  await expect(later).toHaveCount(0);
  await expect(page.locator(".alm-stage-play").getByRole("button", { name: "Pause" })).toBeVisible();
});

test("a film that opens on a picture shows that picture itself", async ({ page, browserName }) => {
  await open(page, await bringFilm(`Bright ${browserName}`, ""));
  await page.waitForTimeout(1500);
  await expect(page.locator(".cut-opening")).toHaveCount(0);
});
