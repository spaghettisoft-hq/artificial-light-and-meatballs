import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "../../test/browser";
import { cast, direct, Project, sendHome, tune } from "./studio-side";
import { Walk } from "./walk";
import { IDEA, KEPT } from "./writers";

const app = (): string => process.env.ALM_E2E_URL ?? "";

let before: ReadonlySet<string>;
test.beforeEach(async () => {
  before = new Set((await cast()).map(({ id }) => id));
});
test.afterEach(() => sendHome(before));

test("makes a commercial, from one line to a file", async ({ page }) => {
  const walk = new Walk(page);
  const film = page.locator(".alm-stage-time");
  const line = (words: string | RegExp) => page.locator("[data-beat] .field-line textarea").filter({ hasText: words });

  await page.goto(app());
  await expect(page.getByRole("textbox", { name: "A new idea" })).toBeFocused();
  await walk.job("Get an idea down", 1, async () => {
    await walk.type(IDEA);
    await walk.press("Enter");
    await expect(page.locator(".hold-seat")).toHaveCount(3);
    await expect(page).toHaveURL(/\/script/);
  });
  const project = new Project(/\/p\/([^/?]+)/.exec(page.url())?.[1] ?? "");

  // Three writers, one script and the drawings, while he does nothing. The end card is set by the film.
  const drawn = page.locator("[data-card] .card-frame img");
  await walk.job("Come back to a script, where he left it", 0, async () => {
    await expect(page.locator(".write-page [data-scene]")).toHaveCount(3);
    await expect(page.locator(".hold")).toHaveCount(0);
    await expect(page).toHaveURL(/\/script/);
  });
  await walk.job("See it, drawn", 1, async () => {
    await walk.click(page.getByRole("link", { name: "Move to Rough Cut" }));
    await expect(page.locator("[data-card]")).toHaveCount(3);
    await expect(page.locator("[data-card] .alm-card-title")).toHaveText("Nothing to hide.");
    await expect(drawn).toHaveCount(2);
    await expect(page.getByRole("button", { name: "Watch it" })).toBeVisible();
    expect(await project.all("approval")).toHaveLength(0);
  });
  await walk.job("See the three takes it came from", 1, async () => {
    await walk.click(page.getByRole("link", { name: "3 drafts" }));
    await expect(page.locator(".pitch").getByRole("button", { name: "Write it" })).toHaveCount(3);
  });
  await walk.job("Keep two lines and write it", 3, async () => {
    for (const words of KEPT) await walk.click(page.getByRole("button", { name: words }).first());
    await walk.click(page.getByRole("button", { name: /with these 2 lines/ }));
    await expect(line(KEPT[0])).toBeVisible();
    await expect(line(KEPT[1])).toBeVisible();
  });

  await walk.job("Fix a line where it stands, and hear it", 1, async () => {
    await walk.click(line("There are two gnomes."));
    await page.keyboard.press("End");
    await walk.type(" Neither has it.");
    await expect.poll(async () => (await project.all("job")).some(({ data }) => data.type === "voice" && data.status === "succeeded" && String(data.input.text).endsWith("Neither has it."))).toBe(true);
  });
  await walk.job("Watch it, from the line he is in", 1, async () => {
    const before = await film.innerText();
    await walk.press("ControlOrMeta+p");
    await expect(film).not.toHaveText(before);
    await page.keyboard.press("ControlOrMeta+p");
  });
  await walk.job("Give the punchline a beat", 1, async () => {
    await page.keyboard.press("Escape");
    await walk.press(".");
    await expect.poll(async () => (await project.all("beat")).some(({ data }) => data.gapFrames > 0)).toBe(true);
    await page.keyboard.press("k");
  });

  const approve = page.getByRole("button", { name: /^Approve \d/ });
  await page.getByRole("link", { name: "Rough Cut", exact: true }).click();
  await walk.job("See the new script drawn before paying for a clip", 0, async () => {
    await expect(drawn).toHaveCount(2, { timeout: 60_000 });
    expect(await project.all("approval")).toHaveLength(0);
  });

  await page.getByRole("link", { name: "Produce", exact: true }).click();
  await walk.job("Price every shot and approve it once", 2, async () => {
    await walk.click(page.getByRole("button", { name: /^Shoot all \d/ }));
    await expect(approve).toBeEnabled();
    await walk.click(approve);
    await expect(page.locator(".alm-strip-bands > span").first()).toBeVisible();
    await expect(page.locator(".alm-strip-bands > span")).toHaveCount(0, { timeout: 90_000 });
  });
  const shot = page.locator(".shot-row").nth(1);
  await shot.locator(".shot-open").click();
  // The script brought Dave and his looks. What it can't know is said once, on his page.
  await walk.job("Say what is always true of somebody, and see it in the prompt", 3, async () => {
    await walk.click(shot.getByRole("link", { name: "Dave" }));
    await walk.click(page.getByRole("textbox", { name: "Add a note about Dave" }));
    await walk.type("Never lets go of his mug");
    await walk.click(page.getByRole("link", { name: "Nothing to Hide" }).first());
    await expect(shot.locator(".prompt")).toContainText("Never lets go of his mug.");
  });
  await shot.getByRole("button", { name: "Another take" }).click();
  await page.getByRole("button", { name: /^Approve \d/ }).click();
  await expect(page.locator(".alm-grid figure")).toHaveCount(2, { timeout: 60_000 });
  const take = await project.find("take", ({ recipe }) => recipe.prompt.includes("Never lets go of his mug."));
  // Its drawing for the storyboard was the first.
  expect(take.data.number).toBe(3);
  await walk.job("Pick the better of two takes", 1, async () => {
    await walk.press("1");
    await expect(shot.locator(".take-tile[data-in-film]")).toContainText("2");
  });

  const room = (name: string) => page.getByRole("link", { name, exact: true }).click();
  const lens = (name: string) => page.locator(".cut-head .segmented").getByText(name, { exact: true }).click();

  await room("Edit");
  await lens("Review");
  await walk.job("Say what is wrong and move on", 2, async () => {
    await walk.press("n");
    await walk.type("Shorter. She already knows.");
    await walk.press("Enter");
    await expect(page.locator('.note[data-stage="draft"]')).toHaveCount(1);
  });
  const note = await project.find("note", ({ body }) => body.startsWith("Shorter"));
  const beat = await project.find("beat", ({ line: words }) => words.endsWith("Neither has it."));
  const finish = (rev: number) => ({ name: "update_note", args: { noteId: note.id, rev, state: "done", reply: "Cut the second half." } });
  await direct([
    {
      when: "The director's notes, in order", say: "Done.",
      calls: [{ name: "edit_script", args: { projectId: project.id, label: "Shorten it", edits: [{ do: "changeBeat", beatId: beat.id, rev: beat.rev, line: "There are two gnomes." }] } }, finish(2), finish(3), finish(4)],
    },
  ]);
  await walk.job("Get his notes done", 1, async () => {
    await walk.click(page.getByRole("button", { name: "Send 1 note" }));
    await expect(page.locator('.note[data-stage="done"]')).toContainText("Cut the second half.");
  });

  await room("Produce");
  await walk.job("Go from the last take to a cut", 1, async () => {
    // ALM put it together by itself once every shot had its take, and says so where he is.
    await expect(page.getByText("Your first cut is ready")).toBeVisible();
    await walk.click(page.getByRole("link", { name: "Edit", exact: true }));
    // He comes back to the lens he left it with.
    await lens("Picture");
    await expect(page.locator(".cut-name")).toContainText("Cut 01");
    await page.keyboard.press("k");
  });
  await walk.job("End on a title", 2, async () => {
    await page.keyboard.press("End");
    await walk.press("t");
    await walk.type("Kee Locks");
    await walk.press("Escape");
    await expect.poll(async () => (await project.find("cut", ({ number }) => number === 1)).data.sections.at(-1)).toMatchObject({ type: "card", text: { title: "Kee Locks" } });
  });
  await page.keyboard.press("v");
  const music = page.getByRole("region", { name: "Music" });
  const scores = music.locator("li > button");
  for (const track of [tune("Slow boil.wav", 196), tune("Brisk.wav", 262)]) {
    await music.getByRole("button", { name: /^Try a/ }).click();
    await page.getByLabel("Add new files").setInputFiles([track]);
    // It is on the list and playing, and the library is out of the way again.
    await expect(scores.filter({ hasText: track.name.replace(".wav", "") })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Add new files")).toHaveCount(0);
  }
  await walk.job("Hear the other score under the same scene", 1, async () => {
    await expect(page.locator(".alm-stage-play").getByRole("button", { name: "Pause" })).toBeVisible();
    await walk.press("1");
    await expect(scores.filter({ hasText: "Slow boil" })).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".alm-stage-play").getByRole("button", { name: "Pause" })).toBeVisible();
    await page.keyboard.press("k");
  });
  await room("Publish");
  await walk.job("Hand over the file", 1, async () => {
    await walk.press("ControlOrMeta+e");
    const problems = page.getByRole("region", { name: "Before everyone sees it" });
    await expect(problems).toContainText("“Slow boil.wav”");
    // Only he can say it, so it is not friction. The export goes on by itself.
    await problems.getByRole("button", { name: "We may use it" }).click();
    const tray = page.getByRole("list", { name: "Finished files" });
    await expect(tray.getByRole("listitem")).toHaveCount(4, { timeout: 180_000 });
    const [download] = await Promise.all([page.waitForEvent("download"), tray.getByRole("link", { name: "Download Master" }).click()]);
    expect(await facts(await readFile(await download.path()))).toMatchObject({ size: "1920x1080", hasSound: true });
  });

  await room("Edit");
  await lens("Review");
  await walk.job("Show the cut to the panel", 1, async () => {
    await walk.click(page.getByRole("button", { name: "Show Cut 01 to the panel" }));
    await expect(page.locator('.note[data-stage="finding"]').first()).toBeVisible({ timeout: 120_000 });
  });
  const findings = page.locator('.note[data-stage="finding"]');
  await expect(page.locator(".panel")).toHaveCount(0);
  await expect(findings.filter({ hasText: "What I saw: A man locks himself out." })).toBeVisible();
  for (let left = await findings.count(); left > 0; left -= 1) {
    await findings.first().locator(".note-body").click();
    await page.keyboard.press("Backspace");
    await expect(findings).toHaveCount(left - 1);
  }
  await walk.job("Approve the cut", 2, async () => {
    await walk.click(page.getByRole("button", { name: "Approve Cut 01" }));
    await walk.click(page.getByRole("button", { name: "It sounds right" }));
    await expect(page.getByRole("dialog", { name: /presents/ })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText("Cut 01 is approved and locked.")).toBeVisible();
  });

  await page.getByRole("link", { name: "Export it" }).click();
  await expect(page).toHaveURL(/\/publish/);
  await walk.job("Send it out as a 9:16 with captions on it", 5, async () => {
    await walk.click(page.getByRole("button", { name: "Another shape or length" }));
    await walk.click(page.getByRole("menuitem", { name: "Make a 9:16" }));
    await expect(page.getByRole("list", { name: "Versions of this film" }).getByRole("button", { name: "9:16" })).toHaveAttribute("aria-pressed", "true");
    await walk.click(page.locator(".export-choice"));
    await walk.click(page.getByRole("checkbox", { name: "Captions on the picture" }));
    await page.keyboard.press("Escape");
    await walk.press("ControlOrMeta+e");
    const tray = page.getByRole("list", { name: "Finished files" });
    await expect(tray.getByRole("listitem")).toHaveCount(4, { timeout: 180_000 });
    const [download] = await Promise.all([page.waitForEvent("download"), tray.getByRole("link", { name: "Download 9:16" }).click()]);
    expect(download.suggestedFilename()).toMatch(/, 9x16, captions\.mp4$/);
    expect(await facts(await readFile(await download.path()))).toMatchObject({ size: "1080x1920", hasSound: true });
    const words = await project.find("asset", ({ name }) => name.endsWith(", captions.srt"));
    expect((await project.file(words.id)).toString()).toContain("I tried the gnome.");
  });
  console.log(walk.report());
});

test("starts a film without a mouse, takes a step back from another room, and finds his place the next day", async ({ page, context }) => {
  await page.goto(app());
  await expect(page.getByRole("textbox", { name: "A new idea" })).toBeFocused();
  await page.keyboard.type("A key, without a mouse.");
  await page.keyboard.press("Enter");
  await page.getByRole("link", { name: "Move to Rough Cut" }).press("Enter");
  await expect(page.locator("[data-card]")).toHaveCount(3);
  await page.getByRole("link", { name: "3 drafts" }).press("Enter");
  // The lines are there to walk along once they are written.
  await expect(page.locator(".pitch footer")).toHaveCount(3);
  for (const key of ["ArrowDown", "ArrowDown", "Enter", "ArrowRight", "ArrowDown", "Enter"]) await page.keyboard.press(key);
  await expect(page.locator(".kept li")).toHaveCount(2);
  await page.keyboard.press("w");
  const line = page.getByRole("textbox", { name: "Line" }).first();
  await expect(line).toHaveValue("Where’s the spare key?");

  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Anyone?");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type("storyboard");
  await expect(page.getByRole("option", { name: "Go to Rough Cut" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/rough-cut/);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.locator(".cut-head .segmented").getByText("Review", { exact: true }).click();
  await expect(page.locator(".review")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByRole("status").filter({ hasText: "Undid “Edit line”." })).toBeVisible();

  await page.getByRole("link", { name: "Rough Cut", exact: true }).click();
  await page.locator("[data-card]").nth(1).focus();
  await expect(page).toHaveURL(/scene=/);
  // Each voice that lands moves the scenes after it by a few frames, and his place moves with them.
  const project = new Project(/\/p\/([^/?]+)/.exec(page.url())?.[1] ?? "");
  await expect.poll(() => project.unsaid(), { message: "lines without a voice" }).toEqual([]);
  await page.waitForTimeout(1000);
  const place = page.url();
  await page.close();
  const tomorrow = await context.newPage();
  await tomorrow.goto(app());
  await expect(tomorrow.locator("[data-card]")).toHaveCount(3);
  expect(tomorrow.url()).toBe(place);
});

/** What a player would find in a video. */
async function facts(video: Buffer): Promise<{ size: string; hasSound: boolean; seconds: number }> {
  const folder = await mkdtemp(join(tmpdir(), "alm-export-"));
  try {
    const path = join(folder, "film.mp4");
    await writeFile(path, video);
    const probed = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", path], { encoding: "utf8" });
    const { streams, format } = JSON.parse(probed) as { streams: { codec_type: string; width?: number; height?: number }[]; format: { duration: string } };
    const picture = streams.find(({ codec_type }) => codec_type === "video");
    return { size: `${picture?.width}x${picture?.height}`, hasSound: streams.some(({ codec_type }) => codec_type === "audio"), seconds: Number(format.duration) };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
