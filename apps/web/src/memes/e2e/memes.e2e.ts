import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "../../test/browser";

const studio = process.env.ALM_E2E_URL ?? "";

/** Four seconds of moving test picture with a beep. Every run gets its own, because ALM stores the same bytes once. */
function clip(path: string): string {
  const picture = `testsrc2=s=640x360:r=24:d=4,hue=h=${Math.floor(Math.random() * 360)}`;
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", picture, "-f", "lavfi", "-i", "sine=f=440:d=4", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", path]);
  return path;
}

async function drop(page: Page, target: string, path: string, type: string): Promise<void> {
  const bytes = (await readFile(path)).toString("base64");
  const dataTransfer = await page.evaluateHandle(
    ([data = "", mime = ""]) => {
      const made = new DataTransfer();
      made.items.add(new File([Uint8Array.from(atob(data), (one) => one.charCodeAt(0))], "clip", { type: mime }));
      return made;
    },
    [bytes, type],
  );
  for (const event of ["dragenter", "dragover", "drop"]) await page.dispatchEvent(target, event, { dataTransfer });
}

test("a dropped clip becomes three options, and the one he fixes is a file", async ({ page }, info) => {
  await page.goto(studio);
  await expect(page.getByRole("textbox", { name: "A new idea" })).toBeVisible();
  await drop(page, ".idea", clip(info.outputPath("clip.mp4")), "video/mp4");
  // 1. Three places are there at once, and then three to choose from.
  await expect(page.locator(".meme-ghost, .bench-tile")).toHaveCount(3, { timeout: 20_000 });
  await expect(page.locator(".bench-tile")).toHaveCount(3, { timeout: 60_000 });

  // 2. He picks one, and types on the picture.
  await page.getByRole("button", { name: "I moved one paragraph" }).click();
  const words = page.getByRole("textbox", { name: "Your words" });
  await words.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("I moved one comma");
  await page.keyboard.press("Escape");
  await page.getByText("1:1", { exact: true }).click();
  await expect.poll(() => page.locator(".bench-frame").evaluate((frame) => frame.clientWidth / frame.clientHeight)).toBeCloseTo(1, 1);

  // Two steps back is the shape and the words. Then forward again.
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(words).toHaveText("I moved one paragraph");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(words).toHaveText("I moved one comma");

  // 3. He takes it with him.
  const file = page.waitForEvent("download", { timeout: 60_000 });
  await page.getByRole("button", { name: "Download" }).click();
  const path = info.outputPath("meme.mp4");
  await (await file).saveAs(path);
  const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path], { encoding: "utf8" });
  expect(streams.trim().split(/\s+/).sort()).toEqual(["audio", "video"]);
});

test("words he was typing survive a crash", async ({ page }, info) => {
  await page.goto(studio);
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=c=0x${Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, "0")}:s=600x400`, "-frames:v", "1", info.outputPath("wall.png")]);
  await drop(page, ".idea", info.outputPath("wall.png"), "image/png");
  await page.getByRole("button", { name: "incident report / no incident" }).click({ timeout: 60_000 });
  const words = page.getByRole("textbox", { name: "Top line" });
  await words.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("half a thou");
  // No goodbye: the page is simply gone, before the pause that saves.
  const address = page.url();
  const next = await page.context().newPage();
  await page.close({ runBeforeUnload: false });
  await next.goto(address);
  await expect(next.getByRole("textbox", { name: "Top line" })).toHaveText("half a thou");
});

test("a word longer than the meme is wide makes the letters smaller, and never leaves the frame", async ({ page }) => {
  await page.goto(studio);
  // The app's own drawing, in the shapes a meme has.
  const spilled = await page.evaluate(async () => {
    const source = "/src/player/index.ts";
    const { cardTemplates, fitCard, renderCard }: typeof import("../../player") = await import(source);
    const words = "Supercalifragilisticexpialidocious dinner";
    return cardTemplates.filter((name) => name.startsWith("meme-")).flatMap((template) =>
      [[400, 400], [300, 533], [533, 300]].flatMap(([width = 0, height = 0]) => {
        const frame = document.body.appendChild(document.createElement("div"));
        frame.style.cssText = `position: fixed; inset: 0 auto auto 0; width: ${width}px; height: ${height}px`;
        const card = frame.appendChild(renderCard({ template, text: { top: words, head: "Notice", words }, overlay: true }, {}));
        fitCard(card);
        const wide = [...card.querySelectorAll("[data-fit]")].map((line) => line.getBoundingClientRect().left + line.scrollWidth);
        frame.remove();
        return Math.max(...wide) > width + 1 ? [`${template} ${width}x${height}`] : [];
      }),
    );
  });
  expect(spilled).toEqual([]);
});

test("his line stays under his caret when somebody changes the layout, and no word becomes a shortcut", async ({ page }, info) => {
  await page.goto(studio);
  await drop(page, ".idea", clip(info.outputPath("clip.mp4")), "video/mp4");
  await page.getByRole("button", { name: "incident report / no incident" }).click({ timeout: 60_000 });
  const cutId = new URL(page.url()).searchParams.get("cut") ?? "";
  // Another device, while the film is past where the words would be.
  const layout = async () => {
    const project = new URL(page.url()).pathname.split("/")[2] ?? "";
    const { entities } = (await (await fetch(`${studio}/api/sync?scope=project&project=${project}`)).json()) as { entities: { id: string; rev: number; data: { sections: { frames: number }[]; signs: { text: object }[] } }[] };
    const cut = entities.find(({ id }) => id === cutId);
    if (!cut) throw new Error("The studio has no such meme.");
    const opening = { id: "opening", type: "card", frames: 48, template: "ground", text: {} };
    const sign = { ...cut.data.signs[0], at: 0, frames: 48, template: "meme-open", text: { words: "incident report", shape: "original" } };
    const change = { id: crypto.randomUUID(), label: "Words first", ops: [{ op: "patch", id: cutId, baseRev: cut.rev, patch: { sections: [opening, ...cut.data.sections], signs: [sign] } }] };
    const answer = await fetch(`${studio}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify(change) });
    if (!answer.ok) throw new Error(await answer.text());
  };
  const words = page.getByRole("textbox", { name: "Top line" });
  await words.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("hold on", { delay: 40 });
  await page.waitForTimeout(500);
  await layout();
  await page.keyboard.type(" give me 2 more minutes", { delay: 60 });
  await expect(words).toBeFocused();
  await expect(words).toHaveText("hold on give me 2 more minutes");
  await page.keyboard.press("Escape");
  await expect(page.locator(".bench-frame")).toContainText("hold on give me 2 more minutes");
  expect(new URL(page.url()).searchParams.get("cut")).toBe(cutId);
  await expect(page.getByRole("button", { name: "Sound on" })).toBeVisible();
});
