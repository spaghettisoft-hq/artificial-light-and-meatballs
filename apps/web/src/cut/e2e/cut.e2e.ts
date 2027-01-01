import { expect, type Page, spliceyIsOn } from "../../test/browser";
import { CutFilm, framesOf, hashesOf, placeOf, spanOf, test } from "./room";

let film: CutFilm;

test.beforeEach(async () => {
  film = await CutFilm.find();
});

const time = async (page: Page): Promise<number> => {
  const [minutes = 0, seconds = 0, frames = 0] = (await page.locator(".alm-stage-time .timecode").first().innerText()).split(":").map(Number);
  return (minutes * 60 + seconds) * 24 + frames;
};
const isPlaying = (page: Page) => page.locator(".alm-stage-play").getByRole("button", { name: "Pause" });

/** Only the web version, so a two minute film is made once. */
async function wantOnlyWeb(page: Page): Promise<void> {
  await page.locator(".export-choice").click();
  for (const name of [/^Master/, /^Captions SRT/]) {
    const box = page.getByRole("checkbox", { name });
    if ((await box.getAttribute("aria-checked")) === "true") await box.click();
  }
  await page.keyboard.press("Escape");
}

test("a blocked track and blocked likeness stop the export, are put right from there, and a new title changes only its own frames", async ({ page, browserName }) => {
  // An explicitly blocked character or score stops public export until swapped or unblocked.
  await film.decide("The Host", "blocked");
  await film.open(page);
  const cut = await film.freshCut(page);
  expect(framesOf(cut)).toBeGreaterThanOrEqual(119 * 24);
  await film.go(page, "Sound");
  await page.getByRole("button", { name: "Rolling boil Temp music" }).click();
  await expect.poll(async () => (await film.latest()).data.mix.activeScoreId).toBeTruthy();
  const withScore = await film.latest();
  await film.patch(withScore.id, {
    mix: {
      ...withScore.data.mix,
      scores: withScore.data.mix.scores.map((score) => (score.id === withScore.data.mix.activeScoreId ? { ...score, rights: "blocked" as const } : score)),
    },
  });
  await film.go(page, "Publish");
  await wantOnlyWeb(page);

  const start = page.getByRole("button", { name: "Export" });
  for (const width of [900, 390, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => spliceyIsOn(start)).toBe(false);
  }
  await start.click();
  const problems = page.getByRole("region", { name: "Before everyone sees it" });
  await expect(problems).toContainText("Rolling boil.wav");
  await problems.getByRole("button", { name: "Use Slow boil instead" }).click();
  await expect(problems).not.toContainText("Rolling boil");
  await expect(problems).toContainText("The Host");
  // Unblocking to parodyPending lets the export go on by itself.
  await film.decide("The Host", "parodyPending");
  // Nothing else is in the way, so it goes on by itself.
  await expect(page.getByRole("progressbar", { name: "Making the files" })).toBeVisible();
  // He keeps working. The film still plays while it renders.
  await page.keyboard.press("Space");
  await expect(isPlaying(page)).toBeVisible();
  await page.keyboard.press("k");
  const tray = page.getByRole("list", { name: "Finished files" });
  await expect(tray.getByRole("listitem")).toHaveCount(1, { timeout: 300_000 });

  // He was at the sound, and what a room had open for its own does not come back with him.
  await film.go(page, "Edit");
  await expect(page.getByRole("radio", { name: "Picture" })).toBeChecked();
  const title = cut.data.sections.findLast((section) => section.type === "card" && section.template === "title");
  if (!title) throw new Error("The demo has no title.");
  const span = spanOf(cut, title.id);
  const place = await placeOf(page, span.at + span.frames / 2, framesOf(cut));
  await page.mouse.click(place.x, place.y);
  const words = page.locator(".card-editor [data-slot=title]");
  await words.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Say it once");
  await expect(words).toHaveText("Say it once");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await film.latest()).data.sections.find(({ id }) => id === title.id)).toMatchObject({ text: { title: "Say it once" } });

  await film.go(page, "Publish");
  const started = Date.now();
  await page.getByRole("button", { name: "Export" }).click();
  await expect.poll(async () => (await film.exports(cut.id)).filter(({ data }) => data.status === "succeeded").length, { timeout: 300_000 }).toBe(2);
  console.log(`${browserName}: the second export took ${((Date.now() - started) / 1000).toFixed(1)} s`);
  await expect(tray.getByRole("listitem")).toHaveCount(1);

  const [before = [], after = []] = await Promise.all(
    (await film.exports(cut.id)).map(async ({ data }) => hashesOf((await film.asset((data.result?.assetIds as string[])[0] ?? "")).sha256)),
  );
  expect(before).toHaveLength(framesOf(cut));
  expect(after).toHaveLength(framesOf(cut));
  const changed = after.flatMap((hash, frame) => (hash === before[frame] ? [] : [frame]));
  expect(changed.length).toBeGreaterThan(0);
  expect(Math.min(...changed)).toBeGreaterThanOrEqual(span.at);
  expect(Math.max(...changed)).toBeLessThan(span.at + span.frames);
});

test("three scores change places under one scene, and the playhead never stops", async ({ page }) => {
  await film.open(page, "?view=sound");
  await film.freshCut(page);
  await page.waitForTimeout(3000);
  await page.keyboard.press("Space");
  await expect(isPlaying(page)).toBeVisible();
  const scores = page.getByRole("region", { name: "Music" });
  let last = await time(page);
  for (const [key, name] of [["1", "Slow boil"], ["3", "Boiled over"], ["2", "Rolling boil"], ["b", "Boiled over"]] as const) {
    await page.waitForTimeout(500);
    await page.keyboard.press(key);
    await expect(scores.getByRole("button", { pressed: true })).toContainText(name);
    const now = await time(page);
    expect(now).toBeGreaterThan(last);
    expect(now - last).toBeLessThan(60);
    await expect(isPlaying(page)).toBeVisible();
    last = now;
  }
  const { mix } = (await film.latest()).data;
  await expect.poll(async () => (await film.latest()).data.mix.activeScoreId).toBe(mix.scores.find(({ name }) => name === "Boiled over")?.id);
});

test("everything a hand does on the strip is one step, and undoes", async ({ page }) => {
  await film.open(page);
  const cut = await film.freshCut(page);
  const lengths = async () => (await film.latest()).data.sections.map(({ frames }) => frames);
  const before = await lengths();
  const all = framesOf(cut);
  const pour = cut.data.sections.findIndex((section) => section.type === "clip");
  const span = spanOf(cut, cut.data.sections[pour]?.id ?? "");

  // Trim: he takes the end of a shot and pulls it in.
  const middle = await placeOf(page, span.at + span.frames / 2, all);
  const edge = await placeOf(page, span.at + span.frames, all);
  await page.mouse.click(middle.x, middle.y);
  await page.mouse.move(edge.x - 3, edge.y);
  await page.mouse.down();
  await page.mouse.move(edge.x - 70, edge.y, { steps: 10 });
  await page.mouse.up();
  await expect(isPlaying(page)).toBeVisible();
  await expect.poll(lengths).not.toEqual(before);
  const trimmed = await lengths();
  expect(trimmed[pour]).toBeLessThan(before[pour] ?? 0);
  expect(trimmed.with(pour, 0)).toEqual(before.with(pour, 0));
  await page.keyboard.press("k");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(lengths).toEqual(before);

  // Lift: he holds a shot, and puts it two places on.
  const from = await placeOf(page, (before[0] ?? 0) + 60, all);
  const [, , , fourth = 0] = before;
  const to = await placeOf(page, before.slice(0, 3).reduce((sum, each) => sum + each, 0) + fourth * 0.8, all);
  await page.waitForTimeout(400);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await expect(page.locator(".cut-lifted")).toBeVisible();
  await page.mouse.move(to.x, to.y - 6, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await film.latest()).data.sections.findIndex(({ id }) => id === cut.data.sections[1]?.id)).toBe(3);
  await expect(page.locator(".cut-lifted")).toHaveCount(0);
  await page.keyboard.press("k");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(lengths).toEqual(before);

  // Keys: split, take out, show another take.
  await page.mouse.click(middle.x, middle.y);
  await page.keyboard.press("s");
  await expect.poll(async () => (await lengths()).length).toBe(before.length + 1);
  await page.keyboard.press("Backspace");
  await expect.poll(async () => (await lengths()).length).toBe(before.length);
  await page.keyboard.press("k");
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(lengths).toEqual(before);
  await page.waitForTimeout(500);
  await page.mouse.click(middle.x, middle.y);
  await page.keyboard.press("2");
  const shown = async () => (await film.latest()).data.sections[pour];
  await expect.poll(async () => JSON.stringify(await shown())).not.toContain(JSON.stringify(cut.data.sections[pour]).match(/"assetId":"([^"]+)"/)?.[1]);
});

test("a title typed on another device during a drag stays, and never replaces the line he is in", async ({ page }) => {
  await film.open(page);
  const cut = await film.freshCut(page);
  const title = cut.data.sections.findLast((section) => section.type === "card" && section.template === "title");
  if (!title) throw new Error("The demo has no title.");
  const words = async () => (await film.latest()).data.sections.find(({ id }) => id === title.id);
  const second = spanOf(cut, cut.data.sections[1]?.id ?? "");
  const edge = await placeOf(page, second.at + second.frames, framesOf(cut));
  await page.mouse.move(edge.x - 3, edge.y);
  await page.mouse.down();
  await page.mouse.move(edge.x - 60, edge.y, { steps: 6 });
  await film.retitle(cut.id, title.id, "From the iPad");
  await page.waitForTimeout(600);
  await page.mouse.move(edge.x - 70, edge.y, { steps: 3 });
  await page.mouse.up();
  await expect.poll(async () => (await film.latest()).data.sections[1]?.frames).toBeLessThan(second.frames);
  expect(await words()).toMatchObject({ text: { title: "From the iPad" } });
  await page.keyboard.press("k");

  const now = await film.latest();
  const span = spanOf(now, title.id);
  await page.waitForTimeout(600);
  const place = await placeOf(page, span.at + span.frames / 2, framesOf(now));
  await page.mouse.click(place.x, place.y);
  const field = page.locator(".card-editor [data-slot=title]");
  await field.click();
  await page.keyboard.press("ControlOrMeta+a");
  await film.retitle(cut.id, title.id, "Theirs");
  await page.waitForTimeout(800);
  await expect(field).toHaveText("From the iPad");
  await page.keyboard.type("Mine", { delay: 60 });
  await expect(page.locator(".status-line")).toContainText("Your “Mine” replaced “Theirs”");
  await expect.poll(words).toMatchObject({ text: { title: "Mine" } });
  await film.retitle(cut.id, title.id, "Theirs again");
  await page.waitForTimeout(800);
  await expect(field).toHaveText("Mine");
  await page.keyboard.press("Escape");
  await expect(field).toHaveText("Theirs again");
});

test("what he does offline survives a reload, meets another device, and undoes", async ({ page, context }) => {
  await film.open(page);
  const cut = await film.freshCut(page);
  const all = framesOf(cut);
  const title = cut.data.sections.findLast((section) => section.type === "card" && section.template === "title");
  const pour = cut.data.sections.find((section) => section.type === "clip");
  if (!title || !pour) throw new Error("The demo has no title or no clip.");
  const now = async () => (await film.cuts()).find(({ id }) => id === cut.id)?.data;
  const click = async (frame: number, length = all) => {
    const place = await placeOf(page, frame, length);
    await page.mouse.click(place.x, place.y);
  };
  const { at, frames } = spanOf(cut, pour.id);

  await context.setOffline(true);
  await click(at + frames / 2);
  await page.keyboard.press("s");
  await click(at + frames * 0.75);
  await page.keyboard.press("]");
  await page.keyboard.press("k");
  const shorter = Math.round(frames / 4);
  await page.waitForTimeout(600);
  const place = spanOf(cut, title.id);
  await click(place.at + place.frames / 2 - shorter, all - shorter);
  const field = page.locator(".card-editor [data-slot=title]");
  await field.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Written offline");
  await page.keyboard.press("Escape");
  await expect(field).toHaveText("Written offline");
  await page.waitForTimeout(600);

  // Another device goes on meanwhile. This one reloads before it is back.
  await film.retitle(cut.id, title.id, "From the iPad");
  await film.patch(cut.id, { mix: { ...cut.data.mix, duckDb: -30 } });
  await page.route("**/api/**", (route) => route.abort());
  await context.setOffline(false);
  await page.reload();
  await expect(page.locator(".alm-strip")).toBeVisible();
  expect((await now())?.sections).toHaveLength(cut.data.sections.length);
  await page.unroute("**/api/**");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));

  await expect.poll(async () => (await now())?.sections.length).toBe(cut.data.sections.length + 1);
  const mine = async () => {
    const data = await now();
    const first = data?.sections.findIndex(({ id }) => id === pour.id) ?? -1;
    return { halves: data?.sections.slice(first, first + 2).map((each) => each.frames), title: data?.sections.find(({ id }) => id === title.id), duckDb: data?.mix.duckDb };
  };
  await expect.poll(mine).toMatchObject({ title: { text: { title: "Written offline" } }, duckDb: -30 });
  const { halves = [] } = await mine();
  const sum = halves.reduce((one, two) => one + two, 0);
  expect(sum).toBeLessThan(frames * 0.8);
  expect(sum).toBeGreaterThan(frames * 0.7);

  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(mine).toMatchObject({ title: { text: { title: "From the iPad" } }, duckDb: -30, halves });
});

test("undo takes back his edit after another device went on, and leaves what they did", async ({ page }) => {
  await film.open(page);
  const cut = await film.freshCut(page);
  const title = cut.data.sections.findLast((section) => section.type === "card" && section.template === "title");
  const [first] = cut.data.sections;
  if (!title || !first) throw new Error("The demo has no title.");
  const now = async () => {
    const sections = (await film.cuts()).find(({ id }) => id === cut.id)?.data.sections ?? [];
    return { first: sections[0]?.frames, title: sections.find(({ id }) => id === title.id) };
  };
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await page.keyboard.press("]");
  await expect.poll(async () => (await now()).first).not.toBe(first.frames);
  const { first: trimmed } = await now();
  await film.retitle(cut.id, title.id, "From the iPad");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(now).toMatchObject({ first: first.frames, title: { text: { title: "From the iPad" } } });
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(now).toMatchObject({ first: trimmed, title: { text: { title: "From the iPad" } } });
});

test("the strip keeps up with his hand", async ({ page, browserName }) => {
  await film.open(page);
  const cut = await film.freshCut(page);
  await page.waitForTimeout(1500);
  const second = spanOf(cut, cut.data.sections[1]?.id ?? "");
  const edge = await placeOf(page, second.at + second.frames, framesOf(cut));
  await page.evaluate(() => {
    const gaps: number[] = [];
    let last = 0;
    const tick = (now: number) => {
      if (last) gaps.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    Object.assign(window, { gaps });
  });
  await page.mouse.move(edge.x - 3, edge.y);
  await page.mouse.down();
  for (let step = 0; step < 80; step++) await page.mouse.move(edge.x - 3 - Math.abs(40 - step) * 3, edge.y);
  await page.mouse.up();
  const gaps = (await page.evaluate(() => Reflect.get(window, "gaps") as number[])).sort((a, b) => a - b);
  const [median = 99, slow = 99] = [gaps[gaps.length >> 1], gaps[Math.floor(gaps.length * 0.95)]];
  console.log(`${browserName}: a frame every ${median.toFixed(1)} ms while trimming, and ${slow.toFixed(1)} ms at the slow end`);
  expect(median).toBeLessThan(18.5);
});

test("the first edit to an approved cut starts the next one", async ({ page }) => {
  await film.open(page);
  const cut = await film.freshCut(page);
  await film.patch(cut.id, { status: "approved" });
  await expect(page.locator(".cut-name")).toContainText("Approved");
  await page.keyboard.press("s");
  await expect(page.locator(".status-line")).toHaveText(`${cut.data.name} is approved, so this is Cut ${String(cut.data.number + 1).padStart(2, "0")}.`);
  await expect.poll(async () => (await film.latest()).data).toMatchObject({ parentId: cut.id, status: "draft", number: cut.data.number + 1 });
  expect((await film.cuts()).find(({ id }) => id === cut.id)?.data.sections).toEqual(cut.data.sections);
});
