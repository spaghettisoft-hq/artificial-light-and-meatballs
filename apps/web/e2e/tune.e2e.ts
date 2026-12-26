import { randomUUID } from "node:crypto";
import { expect, type Page, test } from "../src/test/browser";
import { base, Studio } from "./studio";
import { DEVICES, tooSmall } from "./thumb";

/** Three scenes, each with a first shot. */
async function newWall(): Promise<Studio> {
  const studio = await Studio.create(1);
  const { project } = studio;
  const shot = (sceneId: string, beatIds: string[]) => ({ op: "create", kind: "shot", id: randomUUID(), projectId: project, data: { sceneId, order: "a0", beatIds, title: "", camera: "Medium shot, eye level", prompt: "", characterIds: [], params: {}, frames: 96 } });
  const more = ["a1", "a2"].flatMap((order, index) => {
    const [scene, beat] = [randomUUID(), randomUUID()];
    return [
      { op: "create", kind: "scene", id: scene, projectId: project, data: { order, title: `Scene ${index + 2}`, status: "open", action: "A sofa.", sound: "" } },
      { op: "create", kind: "beat", id: beat, projectId: project, data: { sceneId: scene, order: "a0", line: "So?", speaker: "Host", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } },
      shot(scene, [beat]),
    ];
  });
  await studio.write("The wall", [shot(studio.scene, studio.beats), ...more]);
  return studio;
}
async function openWall(page: Page, { project }: Studio): Promise<void> {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${project}/rough-cut`);
  await expect(page.locator("[data-card]")).toHaveCount(3);
}
const card = (page: Page, number: number) => page.locator("[data-card]").nth(number - 1);
const note = (page: Page, number: number) => card(page, number).getByRole("textbox", { name: /^What should change/ });

type Job = { kind: string; data: { type: string; status: string; input: { prompt?: string; shotId?: string } } };
async function jobs({ project }: Studio, type: string, statuses?: readonly string[]): Promise<Job["data"]["input"][]> {
  const { entities } = (await (await fetch(`${base()}/api/sync?scope=project&project=${project}`)).json()) as { entities: Job[] };
  return entities.flatMap(({ kind, data }) => (kind === "job" && data.type === type && (statuses?.includes(data.status) ?? true) ? [data.input] : []));
}

test("he goes from card to card with the keyboard, says what is off, and waits for nobody", async ({ page }) => {
  const studio = await newWall();
  await openWall(page, studio);
  await card(page, 1).focus();
  await page.keyboard.press("Enter");
  await expect(note(page, 1)).toBeFocused();
  await page.keyboard.type("closer on her");
  await page.keyboard.press("Enter");
  await expect(card(page, 1)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(card(page, 2)).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.type("at night");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await jobs(studio, "crew")).map(({ prompt }) => prompt).sort()).toEqual(["at night", "closer on her"]);
  await expect(card(page, 1).getByRole("status")).toBeVisible();
  // Nothing moved on the wall to make room for it.
  const [one, two] = await Promise.all([card(page, 1).boundingBox(), card(page, 3).boundingBox()]);
  expect(one?.height).toBe(two?.height);
});

test("the line of a card at the bottom is all there when he writes in it", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 560 });
  const studio = await newWall();
  await openWall(page, studio);
  await card(page, 1).focus();
  // As he may have left the wall: only the top half of the line shows over the strip.
  await card(page, 1).evaluate((each) => {
    const scroller = each.closest(".room-scroll");
    const form = each.querySelector(".card-tune")?.getBoundingClientRect();
    if (!scroller || !form) throw new Error("There is no wall.");
    scroller.scrollTop += (form.top + form.bottom) / 2 - scroller.getBoundingClientRect().bottom;
  });
  await page.keyboard.press("Enter");
  const isWhole = () => card(page, 1).locator(".card-tune").evaluate((form) => {
    const { left, bottom } = form.getBoundingClientRect();
    return form.contains(document.elementFromPoint(left + 20, bottom - 2));
  });
  await expect.poll(isWhole).toBe(true);
});

test("the camera follows what he picks, and draws once he is done", async ({ page }) => {
  const studio = await newWall();
  await openWall(page, studio);
  await card(page, 2).getByRole("button", { name: /^Camera:/ }).click();
  const panel = page.getByRole("dialog", { name: "Camera" });
  await panel.getByRole("radio", { name: "Tight" }).click();
  await panel.getByRole("radio", { name: "Low" }).click();
  await expect(panel.getByRole("textbox")).toHaveValue("Tight close-up, low angle");
  expect(await jobs(studio, "draw")).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(card(page, 2).getByRole("button", { name: "Camera: Tight close-up, low angle" })).toBeVisible();
  await expect.poll(async () => (await jobs(studio, "draw")).length).toBe(1);
});

const FAILS = "Take too long";
const SHORTER = "Shorter, as in ";
/**
 * Answers notes as the worker would, until this wall has no open one. Tests run side by side and there is one
 * queue, so a note says itself what comes of it, and whoever gets it can answer.
 */
async function answer(studio: Studio): Promise<void> {
  const post = async (path: string, body: object) => (await fetch(base() + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1", "X-ALM-Agent": "worker" }, body: JSON.stringify(body) })).json().catch(() => undefined);
  await expect(async () => {
    const claimed = await post("/api/worker/claim", { worker: "pretend", types: ["crew"] });
    const prompt = String(claimed?.job.data.input.prompt ?? "");
    const end = prompt === FAILS ? { status: "failed", error: "It took too long." } : prompt.startsWith(SHORTER) ? { status: "succeeded", result: { reply: "It is shorter now.", changeIds: [prompt.slice(SHORTER.length)], places: [] } } : undefined;
    if (end) for (const step of [{ status: "running" }, end]) await post(`/api/worker/jobs/${claimed.job.id}`, { lease: claimed.lease, ...step });
    const open = (await jobs(studio, "crew", ["queued", "running"])).length;
    expect(open).toBe(0);
  }).toPass({ intervals: [100] });
}

for (const device of ["mouse", "thumb"] as const) {
  test.describe(device, () => {
    if (device === "thumb") test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

    test("what the crew answers with can be pressed, and the words beside it open the note", async ({ page }) => {
      const studio = await newWall();
      await openWall(page, studio);
      const press = (name: string) => card(page, 1).getByRole("button", { name })[device === "thumb" ? "tap" : "click"]();
      const say = async (words: string) => {
        await note(page, 1).focus();
        await page.keyboard.type(words);
        await page.keyboard.press("Enter");
      };
      await say(FAILS);
      await expect.poll(async () => (await jobs(studio, "crew")).length).toBe(1);
      await answer(studio);
      await press("Try again");
      await expect.poll(async () => (await jobs(studio, "crew")).length).toBe(2);
      await answer(studio);

      const change = await studio.write("Shorter", [{ op: "patch", id: studio.beats[0] ?? "", baseRev: 1, patch: { line: "Shorter." } }], "The crew");
      await say(SHORTER + change);
      await expect.poll(async () => (await jobs(studio, "crew")).length).toBe(3);
      await answer(studio);
      const reply = card(page, 1).getByText("It is shorter now.");
      await expect(reply).toBeVisible();
      await reply.click({ force: true });
      await expect(note(page, 1)).toBeFocused();
      await note(page, 1).blur();
      await press("Undo");
      await expect.poll(() => studio.line(studio.beats[0] ?? "")).toBe("Line 0.");
      await expect(reply).toBeHidden();
    });
  });
}

test("half a note is still there after the page is killed in the middle of a word", async ({ context }) => {
  const studio = await newWall();
  const page = await context.newPage();
  await openWall(page, studio);
  await note(page, 2).click();
  await page.keyboard.type("he should lean in li");
  await page.close({ runBeforeUnload: false });
  const again = await context.newPage();
  await openWall(again, studio);
  await expect(note(again, 2)).toHaveValue("he should lean in li");
  await expect(note(again, 1)).toHaveValue("");
});

test.describe("on his phone", () => {
  test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

  test("a thumb does the same", async ({ page }) => {
    const studio = await newWall();
    await openWall(page, studio);
    await note(page, 1).tap();
    await page.keyboard.type("closer on her");
    // `touch.e2e.ts` looks at the whole wall. This is about what comes with a note and with the camera.
    const ours = async () => (await tooSmall(page)).filter((each) => !each.startsWith("More for"));
    expect(await ours()).toEqual([]);
    await card(page, 1).getByRole("button", { name: "Send it to the crew" }).tap();
    await expect.poll(async () => (await jobs(studio, "crew")).length).toBe(1);
    await card(page, 1).getByRole("button", { name: /^Camera:/ }).tap();
    await expect(page.getByRole("dialog", { name: "Camera" })).toBeVisible();
    expect(await ours()).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
});
