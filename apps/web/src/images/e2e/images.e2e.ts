import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { expect, type Page, spliceyIsOn, test } from "../../test/browser";
import { begin, drag, dropPicture, elsewhere, filmWithParody, open, options, paidJobs, pick, projectIn, sourcesOf, versionsOf, words } from "./room";

test("an idea and a picture become a finished file that looks like the screen", async ({ page }) => {
  await open(page);
  await page.getByLabel("A new idea").fill("Supper on the roof. Friday at eight");
  await page.getByRole("radio", { name: "Image" }).check({ force: true });
  await page.getByLabel("A new idea").press("Enter");
  // Straight into the room, with five ways to say it.
  await expect(options(page)).toHaveCount(5);
  const projectId = projectIn(page);
  await dropPicture(page, ".start");
  await expect(page.locator(".start-picture:not([data-coming])")).toBeVisible();
  await expect(page.locator(".start-wall .alm-card[data-image]")).toHaveCount(5);
  await pick(page, 1);
  await expect(words(page, "title")).toHaveText("Supper on the roof");
  await expect.poll(() => spliceyIsOn(page.getByRole("button", { name: "Export", exact: true }))).toBe(false);

  // Type on it, move it, and take the move back.
  await words(page, "title").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Late supper");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.words.title).toBe("Late supper");
  // Undo in the middle of a word starts with that word.
  await words(page, "title").click();
  await page.waitForTimeout(500);
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Oops");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(words(page, "title")).toHaveText("Late supper");
  await page.keyboard.press("Escape");
  await drag(page, words(page, "title"), { x: 0, y: -160 });
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.places.title).toBeDefined();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.places.title).toBeUndefined();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.places.title).toBeDefined();

  // Nobody has said whether he may use the picture, so it says so, in the studio's own words.
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.locator(".export-rights")).toContainText("sunset.png");
  await expect(page.getByRole("button", { name: "Export for yourself only" })).toBeEnabled();
  await page.getByRole("button", { name: "We may use it" }).click();
  const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Export the file" }).click()]);
  expect(file.suggestedFilename()).toMatch(/Version 1 1080x1080\.png$/);
  const bytes = await readFile(await file.path());
  await page.locator(".desk-stage").click({ position: { x: 5, y: 5 } });
  const screen = await page.locator(".desk-frame").screenshot();
  await writeFile(test.info().outputPath("file.png"), bytes);
  await writeFile(test.info().outputPath("screen.png"), screen);
  expect(await difference(page, bytes, screen)).toBeLessThan(4);
});

test("one click makes every size, and a change to the words reaches all of them", async ({ page }) => {
  const projectId = await begin("The long simmer. Eleven minutes");
  await open(page, `/p/${projectId}`);
  await pick(page, 1);
  await page.getByRole("button", { name: "Make every size" }).click();
  await expect(page.locator(".size")).toHaveCount(5);
  await expect.poll(async () => new Set((await versionsOf(projectId)).map(({ cut }) => cut.data.versionOf)).size).toBe(2);
  await expect.poll(async () => (await versionsOf(projectId)).map(({ version: { width, height } }) => `${width}x${height}`).sort()).toEqual(["1080x1080", "1080x1350", "1080x1920", "1920x1080", "2400x3600"]);

  await page.getByRole("button", { name: /^Story/ }).click();
  await words(page, "title").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Simmer down");
  await page.keyboard.press("Escape");
  await expect.poll(async () => (await versionsOf(projectId)).filter(({ version }) => version.words.title === "Simmer down").length).toBe(5);
  // Where it sits is this size's own.
  await drag(page, words(page, "title"), { x: 0, y: 60 });
  await expect.poll(async () => (await versionsOf(projectId)).filter(({ version }) => version.places.title).length).toBe(1);
  // Every line stays on the picture in every size.
  for (const name of ["Square", "Portrait", "Story", "Wide", "Poster"]) {
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    const frame = await page.locator(".desk-frame").boundingBox();
    const title = await words(page, "title").boundingBox();
    expect(title?.x).toBeGreaterThanOrEqual((frame?.x ?? 0) - 1);
    expect((title?.x ?? 0) + (title?.width ?? 0)).toBeLessThanOrEqual((frame?.x ?? 0) + (frame?.width ?? 0) + 1);
  }
});

test("two devices that make every size at once have each size once, and one can go by itself", async ({ page, browser }) => {
  const projectId = await begin("The long simmer. Eleven minutes");
  await open(page, `/p/${projectId}`);
  await pick(page, 1);
  await expect.poll(async () => (await versionsOf(projectId)).length).toBe(1);
  const tablet = await browser.newContext();
  const other = await tablet.newPage();
  await open(other, page.url().replace(/^https?:\/\/[^/]+/, ""));
  const pages = [page, other];
  for (const each of pages) await expect(each.locator(".desk-frame")).toBeVisible();
  // Neither has heard of the other's when it makes its own.
  for (const each of pages) await each.context().setOffline(true);
  for (const each of pages) {
    await each.getByRole("button", { name: "Make every size" }).click();
    await expect(each.locator(".size")).toHaveCount(5);
  }
  for (const each of pages) await each.context().setOffline(false);
  await expect.poll(async () => (await versionsOf(projectId)).length, { timeout: 30_000 }).toBe(9);
  for (const each of pages) await expect(each.locator(".size")).toHaveCount(5);

  // The tablet is on its own story, and in the middle of a note, while the other one is worked on.
  const stories = async () => (await versionsOf(projectId)).filter(({ version }) => version.height === 1920);
  const [first, second] = (await stories()).map(({ cut }) => cut.id).sort();
  await page.getByRole("button", { name: /^Story/ }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("cut")).toBe(first);
  await open(other, `/p/${projectId}?cut=${second}`);
  await expect(other.getByRole("button", { name: /^Story/ })).toHaveAttribute("aria-current", "true");
  await other.getByRole("button", { name: "Leave a note" }).click();
  await other.getByRole("textbox", { name: "Write a note" }).pressSequentially("A smudge ");
  await drag(page, words(page, "title"), { x: 0, y: 60 });
  await expect.poll(async () => new Set((await stories()).map(({ version }) => JSON.stringify(version.places))).size).toBe(1);
  await expect.poll(async () => (await stories()).every(({ version }) => version.places.title)).toBe(true);
  await other.keyboard.type("by the pot");
  await expect(other.getByRole("textbox", { name: "Write a note" })).toHaveValue("A smudge by the pot");
  await other.keyboard.press("Enter");
  // Both see the note, and one story.
  for (const each of pages) await expect(each.locator(".picture-notes")).toContainText("A smudge by the pot");
  for (const each of pages) await expect(each.locator(".size")).toHaveCount(5);

  await other.locator(".desk-stage").click({ position: { x: 5, y: 5 } });
  // One that stands on it would be back at all the versions.
  await page.getByRole("button", { name: /^Square/ }).click();
  await other.getByRole("button", { name: "Remove Story" }).click();
  for (const each of pages) await expect(each.locator(".size")).toHaveCount(4);
  await expect(other.getByRole("button", { name: /^Square/ })).toHaveAttribute("aria-current", "true");
  // The first one has the others on it.
  await expect(other.getByRole("button", { name: "Remove Square" })).toHaveCount(0);
  await other.keyboard.press("ControlOrMeta+z");
  for (const each of pages) await expect(each.locator(".size")).toHaveCount(5);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await tablet.close();
});

test("a second version leaves the first alone, and one of them is kept", async ({ page }) => {
  const projectId = await begin("One pot. Zero dishes");
  await open(page, `/p/${projectId}`);
  await pick(page, 1);
  const [first] = await versionsOf(projectId).then((all) => (all.length > 0 ? all : new Promise<typeof all>((resolve) => setTimeout(() => void versionsOf(projectId).then(resolve), 1000))));
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Another version" }).click();
  await pick(page, 3);
  await page.keyboard.press("v");
  await expect(page.locator(".compare-pair figure")).toHaveCount(2);
  await page.getByRole("button", { name: "Keep this one" }).first().click();
  await expect(page.locator(".versions .version-kept")).toHaveCount(1);
  await expect(page.locator(".version-art")).toHaveCount(2);
  const now = await versionsOf(projectId);
  expect(now.find(({ cut }) => cut.id === first?.cut.id)?.cut.rev).toBe(first?.cut.rev);
});

test("a new picture has a price first, and costs nothing until he says yes", async ({ page }) => {
  const projectId = await begin("Steam club. Sundays only");
  await open(page, `/p/${projectId}`);
  await page.getByRole("button", { name: "New picture" }).click();
  await page.getByLabel("What is in the picture").fill("A red pot on a dark stove, seen from above");
  await page.getByLabel("What is in the picture").press("Enter");
  const card = page.getByRole("dialog", { name: "Make a new picture" });
  await expect(card).toContainText("0.75 credits");
  expect(await paidJobs(projectId)).toEqual([]);
  await card.getByRole("button", { name: "Approve 0.75 credits" }).click();
  await page.getByRole("button", { name: "Use this new picture" }).click({ timeout: 30_000 });
  await expect(page.locator(".start-wall .alm-card[data-image]")).toHaveCount(5);
  expect(await paidJobs(projectId)).toEqual(["succeeded"]);
});

test("what another device changes while he drags is still there when he lets go", async ({ page }) => {
  const projectId = await begin("Two hands. One poster");
  await open(page, `/p/${projectId}`);
  await pick(page, 1);
  await expect.poll(async () => (await versionsOf(projectId)).length).toBe(1);
  const box = await words(page, "title").boundingBox();
  if (!box) throw new Error("There is no headline.");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 90, { steps: 6 });
  await elsewhere(projectId, (version) => ({ ...version, words: { ...version.words, line: "From the iPad" } }));
  await expect(words(page, "line")).toHaveText("From the iPad");
  await page.mouse.move(x, y + 120, { steps: 3 });
  await page.mouse.up();
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.places.title).toBeDefined();
  expect((await versionsOf(projectId))[0]?.version.words.line).toBe("From the iPad");
});

/** A picture as a browser writes one, with stripes nobody had before. */
const drawnHere = async (page: Page): Promise<Buffer> => {
  const url = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 640, height: 360 });
    const stripes = Array.from({ length: 32 }, () => Math.floor(Math.random() * 256));
    // Every fourth number is how solid it is.
    const pixels = Uint8ClampedArray.from({ length: 640 * 360 * 4 }, (_, at) => (at % 4 === 3 ? 255 : (stripes[Math.floor((at % 2560) / 320) * 4 + (at % 4)] ?? 0)));
    canvas.getContext("2d")?.putImageData(new ImageData(pixels, 640, 360), 0, 0);
    return canvas.toDataURL("image/png");
  });
  return Buffer.from(url.replace(/^.*,/, ""), "base64");
};

for (const kind of ["clip", "still", "studio picture", "picture from the library"] as const) {
  test(`a ${kind} out of a film answers for whoever is in the film`, async ({ page }, info) => {
    const [title, name] = [`Boil ${info.project.name} ${kind}`, `Gordo ${info.project.name} ${kind}`];
    const path = info.outputPath(kind === "clip" ? "pot.mp4" : "pot.png");
    const picture = `testsrc2=s=640x360:r=24:d=2,hue=h=${Math.floor(Math.random() * 360)}`;
    const encode = kind === "clip" ? ["-c:v", "libx264", "-pix_fmt", "yuv420p"] : ["-frames:v", "1"];
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", picture, ...encode, path]);
    const isStudios = kind === "studio picture" || kind === "picture from the library";
    // The studio's own was drawn by this browser too, so a plain copy of it would be the same file again.
    const bytes = isStudios ? await drawnHere(page) : await readFile(path);
    const fileId = await filmWithParody(title, name, { name: `Pot of ${title}`, mime: kind === "clip" ? "video/mp4" : "image/png", bytes }, isStudios);
    const projectId = await begin("Supper on the roof");
    await open(page, `/p/${projectId}`);
    if (kind === "picture from the library") {
      await page.getByRole("button", { name: "Add a picture" }).click();
      await page.getByRole("textbox", { name: /Search$/ }).fill(`Pot of ${title}`);
      await page.locator(".picker-grid").getByRole("button", { name: `Pot of ${title}` }).click();
    } else {
      await page.getByRole("button", { name: "Film frame" }).click();
      const film = page.getByRole("button", { name: title });
      if (await film.isVisible()) await film.click();
      await expect(page.locator(".film-frame-screen")).toBeVisible();
      await page.getByRole("button", { name: "Use this frame" }).click();
    }
    await expect(page.locator(".start-picture:not([data-coming])")).toBeVisible();
    await pick(page, 1);
    await expect.poll(async () => (await versionsOf(projectId))[0]?.version.picture?.id).toBeTruthy();
    // The file is cleared. The person in it is not.
    await page.getByRole("button", { name: "Export" }).click();
    await expect(page.locator(".export-rights")).toContainText(`${name} is a parody nobody has signed off.`);
    await expect(page.getByRole("button", { name: "Export for yourself only" })).toBeEnabled();
    // The file itself stays free of what one film did with it.
    expect(await sourcesOf(fileId)).toBeUndefined();
  });
}

test("a file never goes out with words nobody can read, without saying so", async ({ page }) => {
  const projectId = await begin("Supper on the roof. Friday at eight");
  await open(page, `/p/${projectId}`);
  await pick(page, 1);
  await expect.poll(async () => (await versionsOf(projectId)).length).toBe(1);
  const said = page.getByText("can’t be read on what is behind");
  await page.getByRole("button", { name: "Export" }).click();
  await expect(page.getByRole("button", { name: "Export the file" })).toBeEnabled();
  await expect(said).toHaveCount(0);
  // The card is open when another device paints the headline in the color it lies on.
  await elsewhere(projectId, (now) => ({ ...now, design: "full", places: {}, inks: { title: now.colors.ground } }));
  await expect(page.getByText("The headline can’t be read on what is behind it.")).toBeVisible();
  await page.getByRole("button", { name: "Use a color that reads" }).click();
  await expect(said).toHaveCount(0);
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.inks.title).toBeUndefined();
  await expect(page.getByRole("button", { name: "Export the file" })).toBeEnabled();
});

test("work done offline is all there when the studio is back", async ({ page, context }) => {
  const projectId = await begin("Sauce first. Questions later");
  await open(page, `/p/${projectId}`);
  await pick(page, 1);
  await expect.poll(async () => (await versionsOf(projectId)).length).toBe(1);
  await context.setOffline(true);
  await words(page, "title").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Offline sauce");
  await page.keyboard.press("Escape");
  await drag(page, words(page, "title"), { x: 0, y: 90 });
  await expect(words(page, "title")).toHaveText("Offline sauce");
  expect((await versionsOf(projectId))[0]?.version.words.title).toBe("Sauce first");
  await context.setOffline(false);
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.words.title, { timeout: 30_000 }).toBe("Offline sauce");
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.places.title).toBeDefined();
});

test("a crash in the middle of a word loses nothing", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "Only Chromium can be crashed on purpose.");
  const projectId = await begin("Before the crash");
  await open(page, `/p/${projectId}`);
  await pick(page, 1);
  await expect.poll(async () => (await versionsOf(projectId)).length).toBe(1);
  const address = page.url();
  await words(page, "title").click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Half a hea");
  // No pause, so nothing has been saved in the usual way yet.
  void page.goto("chrome://crash").catch(() => undefined);
  await page.waitForEvent("crash");
  const next = await context.newPage();
  await next.goto(address);
  await expect(words(next, "title")).toHaveText("Half a hea");
  await expect.poll(async () => (await versionsOf(projectId))[0]?.version.words.title).toBe("Half a hea");
});

test("every letter is on the picture within a tenth of a second", async ({ page }) => {
  const projectId = await begin("Type on me. And on nothing else");
  await open(page, `/p/${projectId}`);
  await pick(page, 1);
  await page.getByRole("button", { name: "Make every size" }).click();
  await expect(page.locator(".size")).toHaveCount(5);
  await words(page, "title").click();
  await page.evaluate(() => {
    const times: number[] = [];
    Object.assign(window, { times });
    window.addEventListener("keydown", () => {
      const started = performance.now();
      requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - started)));
    }, { capture: true });
  });
  await page.keyboard.type(" and keep going until it has to get smaller", { delay: 30 });
  await page.waitForTimeout(600);
  const times = await page.evaluate(() => (window as unknown as { times: number[] }).times);
  const slowest = Math.max(...times);
  test.info().annotations.push({ type: "slowest letter", description: `${slowest.toFixed(0)} ms` });
  console.log(`  slowest letter ${slowest.toFixed(0)} ms, middle ${times.sort((a, b) => a - b)[Math.floor(times.length / 2)]?.toFixed(0)} ms`);
  expect(slowest).toBeLessThan(100);
});

/** How far two pictures are apart on average, out of 255, once both are the same size. */
async function difference(page: Page, file: Buffer, screen: Buffer): Promise<number> {
  return page.evaluate(
    async ([one, other]) => {
      const read = async (data: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = 200;
        canvas.height = 200;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("No canvas");
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, 200, 200);
        return context.getImageData(0, 0, 200, 200).data;
      };
      const [a, b] = [await read(one ?? ""), await read(other ?? "")];
      let sum = 0;
      for (let at = 0; at < a.length; at++) sum += Math.abs((a[at] ?? 0) - (b[at] ?? 0));
      return sum / a.length;
    },
    [file.toString("base64"), screen.toString("base64")],
  );
}
