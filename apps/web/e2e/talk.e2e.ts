// Giving a talk: the full screen, its keys and a reload in the middle.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, type Page, spliceyIsOn, test } from "../src/test/browser";
import { base } from "./studio";

// Playwright's WebKit sometimes stalls while opening a page. A second try is reported as flaky.
test.describe.configure({ retries: 1 });

const SECONDS = 8;
const FPS = 24;

async function send(path: string, body: unknown): Promise<unknown> {
  const response = await fetch(base() + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

/** A clip nobody filmed, stored in the studio. The worker is not here to look at it, so this says what it is. */
async function addClip(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "alm-talk-"));
  try {
    const file = join(folder, "clip.mp4");
    const input = ["-f", "lavfi", "-i", `testsrc2=s=640x360:r=${FPS}:d=${SECONDS}`];
    // The engines run side by side in one studio, and the same bytes twice are one upload.
    const own = ["-metadata", `comment=${randomUUID()}`];
    await promisify(execFile)("ffmpeg", ["-v", "error", ...input, ...own, "-c:v", "libx264", "-preset", "ultrafast", "-g", "12", "-pix_fmt", "yuv420p", "-movflags", "+faststart", file]);
    const bytes = await readFile(file);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const about = { sha256, bytes: bytes.length, name: "clip.mp4", mime: "video/mp4", workspace: "studio" };
    const start = (await send("/api/uploads", about)) as { uploadId?: string; assetId?: string };
    if (start.assetId) return start.assetId;
    const headers = { "X-ALM": "1", "Upload-Offset": "0" };
    const stored = await fetch(`${base()}/api/uploads/${start.uploadId}`, { method: "PATCH", headers, body: bytes });
    const { assetId } = (await stored.json()) as { assetId: string };
    const facts = { width: 640, height: 360, frames: SECONDS * FPS, fps: FPS, durationMs: SECONDS * 1000 };
    await send("/api/changes", { id: randomUUID(), label: "Look at a clip", ops: [{ op: "patch", id: assetId, baseRev: 1, patch: facts }] });
    return assetId;
  } finally {
    await rm(folder, { recursive: true });
  }
}

/** Three slides. The first is a clip. */
async function writeTalk(): Promise<string> {
  const assetId = await addClip();
  const [projectId, sceneId, shotId, takeId, ...beats] = Array.from({ length: 7 }, () => randomUUID());
  const make = (kind: string, id: string | undefined, data: object, home: string | null | undefined = projectId) => ({ op: "create", kind, id, projectId: home, data });
  const recipe = { provider: "upload", model: "", prompt: "", params: {}, referenceAssetIds: [] };
  await send("/api/changes", {
    id: randomUUID(),
    label: "Write a talk",
    ops: [
      make("project", projectId, { type: "presentation", title: "Slowly", stage: "writing", workspace: "studio", fps: FPS, aspect: "16:9", archived: false }, null),
      make("scene", sceneId, { order: "a0", title: "One", status: "open", action: "", sound: "" }),
      ...beats.map((id, index) => make("beat", id, { sceneId, order: `a${index}`, line: `Slide ${index + 1}.`, action: "", advance: { type: "cue" }, gapFrames: 0, alternates: [] })),
      make("shot", shotId, { sceneId, order: "a0", beatIds: beats.slice(0, 1), title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: SECONDS * FPS, pickedTakeId: takeId }),
      make("take", takeId, { shotId, number: 1, assetId, recipe, status: "picked" }),
    ],
  });
  return `/p/${projectId}/script`;
}

/** Seconds into the clip that is on screen. The one before may still be under it. */
const clipAt = (page: Page) => page.locator(".talk-now video.alm-layer[data-front]").evaluateAll((all) => (all[0] instanceof HTMLVideoElement ? all[0].currentTime : -1));

test("a talk starts its clip with the full screen, keeps other keys out, and comes back to its slide after a reload", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(base() + (await writeTalk()));
  // From another room, as he would. A browser plays nothing on a page he has not touched yet.
  await page.getByRole("navigation", { name: "Rooms" }).getByRole("link", { name: "Rehearse" }).click();
  const talk = page.locator(".rehearsal");
  await expect.poll(() => spliceyIsOn(talk.getByRole("button", { name: "Full screen" }))).toBe(false);
  const place = talk.locator(".talk-place");
  const clock = talk.getByRole("button", { name: /the clock$/ });
  await expect(place).toContainText("1 of 3");
  // It plays while he gets ready.
  await expect.poll(() => clipAt(page)).toBeGreaterThan(2);

  await page.keyboard.press("f");
  await expect(talk).toHaveAttribute("data-full", "");
  // The talk begins here, so the clip starts over and goes on.
  await expect.poll(() => clipAt(page), { intervals: [50] }).toBeLessThan(1);
  await expect.poll(() => clipAt(page)).toBeGreaterThan(1.5);

  for (const key of ["c", "?", "ControlOrMeta+k"]) await page.keyboard.press(key);
  await page.waitForTimeout(200);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(place).toContainText("1 of 3");
  await expect(clock).toHaveText("0:00");

  await page.keyboard.press("ArrowRight");
  await expect(place).toContainText("2 of 3");
  await expect(clock).not.toHaveText("0:00");

  await page.reload();
  await expect(place).toContainText("2 of 3");
  await expect(clock).toHaveAccessibleName("Stop the clock");
  // It stays there once everything has loaded.
  await page.waitForTimeout(1500);
  await expect(place).toContainText("2 of 3");
  await page.keyboard.press("ArrowRight");
  await expect(place).toContainText("3 of 3");
  // Nothing fills the screen now, so the other keys are back.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator("dialog[open]")).toHaveCount(1);
});
