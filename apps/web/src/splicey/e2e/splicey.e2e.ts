import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { picture } from "../../cards/e2e/film";
import { expect, type Page, test } from "../../test/browser";
import { repo } from "../../test/open-stack";

const base = () => process.env.ALM_E2E_URL ?? "";

/* Splicey in a real window: the key, the pen over anything, what goes out and what comes back. Nobody listens here, so what is said is typed. The pretend brain says what it was sent. */

async function film(page: Page): Promise<string> {
  const [id, scene] = [randomUUID(), randomUUID()];
  const ops = [
    { op: "create", kind: "project", id, projectId: null, data: { type: "commercial", title: "Soup", idea: "Soup.", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } },
    { op: "create", kind: "scene", id: scene, projectId: id, data: { order: "a0", title: "The kitchen", status: "open", action: "A pot.", sound: "" } },
  ];
  const response = await fetch(`${base()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ id: randomUUID(), label: "Seed", ops }) });
  if (!response.ok) throw new Error(await response.text());
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${id}/rough-cut`);
  await expect(page.getByRole("region", { name: "The whole film" }).locator("canvas").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Call Splicey" })).toBeVisible();
  return id;
}

const him = (page: Page) => page.getByRole("region", { name: "Splicey" });

async function draw(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
}

test("he is there with the key, the pointer draws, and what is drawn goes along with the words", async ({ page }) => {
  const project = await film(page);
  await page.keyboard.down("Alt");
  await expect(him(page).locator("[data-mood=looking]")).toBeVisible();
  await draw(page, [300, 250], [500, 330]);
  await draw(page, [520, 200], [640, 300]);
  await expect(him(page).locator("[data-mark]")).toHaveCount(2);
  await page.keyboard.up("Alt");
  await expect(him(page).getByText("I see it. What about it?")).toBeVisible();
  const field = him(page).getByRole("textbox", { name: "Tell Splicey" });
  await field.fill("Swap these.");
  await field.press("Enter");
  // They stay until there is an answer, and he goes along to another page without them.
  await expect(him(page).locator("[data-sent] [data-mark]")).toHaveCount(2);
  await expect(him(page).getByText("Looking at the page")).toBeVisible();
  // As he says it, and then all of it.
  await expect(him(page).getByText(/^You said “[^”]+…$/)).toBeVisible();
  await expect(him(page).getByText(`Swap these.” on /p/${project}/rough-cut`)).toBeVisible();
  await expect(him(page).locator("[data-mark]")).toHaveCount(0);
  await page.getByRole("link", { name: "Projects" }).first().click();
  await expect(page).toHaveURL(/\/projects/);
  await page.keyboard.press("Escape");
  await expect(him(page)).toHaveCount(0);
});

test("the pen goes over a sheet, and Escape sends him home before it closes the sheet", async ({ page }) => {
  await film(page);
  await page.keyboard.press("ControlOrMeta+k");
  const sheet = page.locator("dialog[open]");
  await expect(sheet).toBeVisible();
  await page.keyboard.down("Alt");
  await expect(him(page).locator("[data-mood=looking]")).toBeVisible();
  await draw(page, [500, 200], [650, 260]);
  await expect(him(page).locator("[data-mark]")).toHaveCount(1);
  await page.keyboard.up("Alt");
  await expect(him(page).getByText("I see it. What about it?")).toBeVisible();
  await him(page).getByRole("textbox", { name: "Tell Splicey" }).click();
  await page.keyboard.press("Escape");
  await expect(him(page)).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("the pen goes over a film on the full screen", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Playwright's WebKit has no full screen.");
  const project = await film(page);
  await page.goto(`${base()}/p/${project}/edit`);
  await page.getByRole("button", { name: /full screen/i }).first().click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  // The window loses the keyboard for a moment while it grows, and a key that was down then is let go.
  await expect(async () => {
    await page.keyboard.up("Alt");
    await page.keyboard.down("Alt");
    await expect(him(page).locator("[data-mood=looking]")).toBeVisible({ timeout: 700 });
  }).toPass();
  await draw(page, [300, 250], [500, 330]);
  await expect(him(page).locator("[data-mark]")).toHaveCount(1);
  await page.keyboard.up("Alt");
});

test("he stands on the film, and hops away from the pointer", async ({ page }) => {
  await film(page);
  await page.keyboard.down("Alt");
  await expect(him(page)).toHaveAttribute("data-corner", "bottom-right");
  await expect(him(page).locator("[data-mood=looking]")).toBeVisible();
  const [own, strip] = [await him(page).locator(".splicey-stand").boundingBox(), await page.locator(".strip").boundingBox()];
  expect(own!.y + own!.height).toBeLessThanOrEqual(strip!.y);
  await page.mouse.move(600, 300);
  await page.mouse.move(own!.x + 40, own!.y + 40, { steps: 5 });
  await expect(him(page)).toHaveAttribute("data-corner", "bottom-left");
  await page.keyboard.press("Escape");
  await page.keyboard.up("Alt");
});

test("a ring on the timeline says which seconds and which scene it is", async ({ page }) => {
  await film(page);
  const strip = (await page.locator(".alm-strip").boundingBox())!;
  await page.keyboard.down("Alt");
  await expect(him(page).locator("[data-mood=looking]")).toBeVisible();
  const [x, y] = [strip.x + strip.width / 2, strip.y + strip.height / 2];
  const at = (turn: number): [number, number] => [x + 60 * Math.cos(turn), y + 30 * Math.sin(turn)];
  await page.mouse.move(...at(0));
  await page.mouse.down();
  for (let step = 1; step <= 24; step += 1) await page.mouse.move(...at((step / 24) * 2 * Math.PI));
  await page.mouse.up();
  await page.keyboard.up("Alt");
  const field = him(page).getByRole("textbox", { name: "Tell Splicey" });
  await expect(him(page).getByText("I see it. What about it?")).toBeVisible();
  await field.fill("This drags.");
  await field.press("Enter");
  await expect(him(page).getByText(/timeline, 1 scenes with their sound[^]*, [\d.]+ s to [\d.]+ s\.[^]*scene, 1 of 1: The kitchen,/)).toBeVisible();
  // What he talks about lights up, over the scene itself.
  const [ring, card] = [him(page).locator(".splicey-lit i"), page.locator(".card")];
  await expect(ring).toHaveCount(1);
  await expect.poll(async () => { const [a, b] = [await ring.boundingBox(), await card.boundingBox()]; return a && b && Math.abs(a.x - b.x) + Math.abs(a.y - b.y) < 8; }).toBe(true);
});

test("he gets out of the way of what he talks about", async ({ page }) => {
  const project = await film(page);
  const scene = await page.locator(".card [data-frame]").getAttribute("data-frame");
  await page.goto(`${base()}/p/${project}/rough-cut?scene=${scene}&open=scene`);
  // The scene is open on the right, where he comes up.
  const panel = page.locator(".scene-panel");
  await panel.waitFor();
  await expect(page.getByRole("button", { name: "Call Splicey" })).toBeVisible();
  await page.keyboard.down("Alt");
  await expect(him(page).locator("[data-mood=looking]")).toBeVisible();
  const { x, y, width, height } = (await panel.boundingBox())!;
  await draw(page, [x - 200, y + height / 2], [x + width / 2, y + height / 2]);
  await page.keyboard.up("Alt");
  const field = him(page).getByRole("textbox", { name: "Tell Splicey" });
  await expect(him(page).getByText("I see it. What about it?")).toBeVisible();
  // A sheet that came and went took him along, and he still knows how large he is.
  await page.keyboard.press("ControlOrMeta+k");
  await expect(page.locator("dialog[open] .splicey")).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await field.fill("Light it.");
  await field.press("Enter");
  await expect(him(page).locator(".splicey-lit i")).not.toHaveCount(0);
  await expect.poll(async () => {
    const [lit, own] = [(await him(page).locator(".splicey-lit i").first().boundingBox())!, (await him(page).locator(".splicey-stand").boundingBox())!];
    return Math.max(0, Math.min(lit.x + lit.width, own.x + own.width) - Math.max(lit.x, own.x)) * Math.max(0, Math.min(lit.y + lit.height, own.y + own.height) - Math.max(lit.y, own.y));
  }).toBe(0);
});

test("Stop ends what he is at, and says so", async ({ page }) => {
  await film(page);
  await page.getByRole("button", { name: "Call Splicey" }).click();
  const field = him(page).getByRole("textbox", { name: "Tell Splicey" });
  await field.fill("Shorter.");
  await field.press("Enter");
  await him(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(him(page).getByText("I stopped. What I did until then stays.")).toBeVisible();
  await expect(page.getByText("didn’t reach the studio")).toHaveCount(0);
});

test("a picture dropped where nothing wants it goes to him, and to the studio with the words", async ({ page }) => {
  const project = await film(page);
  await page.goto(`${base()}/p/${project}/script`);
  await expect(page.getByRole("button", { name: "Call Splicey" })).toBeVisible();
  // A picture nobody has, or the studio would know it already.
  const transfer = await page.evaluateHandle(async () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 320, height: 240 });
    const context = canvas.getContext("2d")!;
    context.fillText(String(Math.random()), 20, 120);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
    const data = new DataTransfer();
    data.items.add(new File([blob!], "coat.png", { type: "image/png" }));
    return data;
  });
  await page.dispatchEvent("body", "dragover", { dataTransfer: transfer });
  await expect(him(page).locator("[data-mood=coming]")).toBeVisible();
  await page.dispatchEvent("body", "drop", { dataTransfer: transfer });
  await expect(him(page).getByText("What should I do with it?")).toBeVisible();
  await expect(him(page).getByRole("img", { name: "Picture 1" })).toBeVisible();
  const field = him(page).getByRole("textbox", { name: "Tell Splicey" });
  await field.fill("Give Nonna this coat.");
  await field.press("Enter");
  await expect(him(page).getByText("You said “Give Nonna this coat.” on")).toBeVisible();
  await expect(him(page).getByText("With 1 picture.")).toBeVisible();
});

/** Says it to him, and waits for what he says. */
async function tell(page: Page, words: string): Promise<void> {
  await page.getByRole("button", { name: "Call Splicey" }).click();
  const field = him(page).getByRole("textbox", { name: "Tell Splicey" });
  await field.fill(words);
  await field.press("Enter");
}

test("he presses a button and goes to a page for the director", async ({ page }) => {
  const project = await film(page);
  await tell(page, 'Do {"do":"press","name":"outline"}');
  await expect(him(page).getByText("Done. Pressed “Outline”.")).toBeVisible();
  await expect(page).toHaveURL(/view=outline/);
  await page.keyboard.press("Escape");
  await tell(page, `Do {"do":"goTo","page":"/p/${project}/edit"}`);
  await expect(him(page).getByText(`It is on /p/${project}/edit`)).toBeVisible();
  await expect(page.getByRole("link", { name: "Edit", exact: true })).toHaveAttribute("aria-current", /./);
});

test("he finds what is further down in a list, and brings it on the screen", async ({ page }) => {
  const project = await film(page);
  const ops = Array.from({ length: 12 }, (_, index) => ({ op: "create", kind: "scene", id: randomUUID(), projectId: project, data: { order: `a${"123456789ABC"[index]}`, title: `Scene ${index + 2}`, status: "open", action: "A pot.", sound: "" } }));
  const response = await fetch(`${base()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ id: randomUUID(), label: "More", ops }) });
  expect(response.ok).toBe(true);
  const last = page.locator(".card", { hasText: "13" }).last();
  await expect(page.locator(".card")).toHaveCount(13);
  await expect(last).not.toBeInViewport();
  await tell(page, 'Do {"do":"press","name":"scene13"}');
  await expect(him(page).getByText("“13 of 13: Scene 13” is on the screen now.")).toBeVisible();
  await expect(last).toBeInViewport();
});

test("he puts a pasted picture on somebody's sheet, and says when something isn't there", async ({ page }) => {
  await film(page);
  const [person, asset] = [randomUUID(), await picture()];
  const data = { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" };
  const response = await fetch(`${base()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ id: randomUUID(), label: "Cast", ops: [{ op: "create", kind: "character", id: person, projectId: null, data }] }) });
  expect(response.ok).toBe(true);
  await page.goto(`${base()}/cast/${person}`);
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toHaveValue("Gail");
  await tell(page, `Do {"do":"press","name":"front","pictures":["${asset}"]}`);
  await expect(him(page).getByText("Done. Put there: one picture.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Look at Front" })).toBeVisible();
  await page.keyboard.press("Escape");
  await tell(page, 'Do {"do":"press","name":"shoot","centicredits":3100}');
  await expect(him(page).getByText("Not done. There is no “shoot” on the screen now.")).toBeVisible();
});

test("one Undo takes back what he wrote, and leaves it when it changed again", async ({ page }) => {
  await film(page);
  const title = page.getByRole("textbox", { name: "Scene heading" });
  await title.waitFor();
  const scene = await page.locator(".card [data-frame]").getAttribute("data-frame");
  const write = (text: string, baseRev: number) => tell(page, `Write ${JSON.stringify({ op: "patch", id: scene, baseRev, patch: { title: text } })}`);
  await write("The cellar", 1);
  await expect(title).toHaveValue("The cellar");
  await him(page).getByRole("button", { name: "Undo" }).click();
  await expect(him(page).getByText("Taken back")).toBeVisible();
  await expect(title).toHaveValue("The kitchen");
  await page.keyboard.press("Escape");
  await write("The attic", 3);
  await expect(him(page).getByRole("button", { name: "Undo" })).toBeVisible();
  await title.fill("The attic, at night");
  await expect.poll(async () => ((await (await fetch(`${base()}/api/entities/${scene}/history`)).json()) as unknown[]).length).toBe(5);
  await him(page).getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Some of it changed again since, so undo left all of it alone.")).toBeVisible();
  await expect(title).toHaveValue("The attic, at night");
});

test("he is there over the pictures to choose from, and they stay open", async ({ page }) => {
  await film(page);
  const [person, one, two] = [randomUUID(), await picture(), await picture()];
  const data = { name: "Gail", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", sheet: [{ id: randomUUID(), place: "front", candidateIds: [one, two] }] };
  const response = await fetch(`${base()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ id: randomUUID(), label: "Cast", ops: [{ op: "create", kind: "character", id: person, projectId: null, data }] }) });
  expect(response.ok).toBe(true);
  await page.setViewportSize({ width: 700, height: 700 });
  await page.goto(`${base()}/cast/${person}`);
  await page.getByRole("button", { name: "Look at Front" }).click();
  const choices = page.locator(".sheet-choices:popover-open");
  await expect(choices).toBeVisible();
  // They lie over his corner, and he over them.
  await tell(page, 'Do {"do":"press","name":"front-use-this-one"}');
  await expect(him(page).getByText("Done. Pressed “Use this one”.")).toBeVisible();
  await expect(choices).toHaveCount(0);
  await expect(him(page).getByRole("button", { name: "Undo" })).toBeVisible();
});

/** The class names of all small surfaces in the source. */
async function surfaces(): Promise<string[]> {
  const src = join(repo, "apps/web/src");
  const files = (await readdir(src, { recursive: true })).filter((name) => name.endsWith(".tsx") && !name.includes(".test."));
  const texts = await Promise.all(files.map((name) => readFile(join(src, name), "utf8")));
  return [...new Set(texts.flatMap((text) => [...text.matchAll(/<(?:Popover|MenuList)\b[^<]*?className="([^"]+)"/g)].flatMap(([, names = ""]) => names.split(" "))))];
}

test("a small surface that he is a part of gives him no other look", async ({ page }) => {
  await film(page);
  const mark = await page.getByRole("button", { name: "Call Splicey" }).evaluate((element) => element.outerHTML);
  await tell(page, "Hello");
  await expect(him(page).getByRole("button", { name: "That one" })).toBeVisible();
  // The rules of every room, also of those that aren't open.
  const built = join(repo, "apps/web/dist/assets");
  for (const file of (await readdir(built)).filter((name) => name.endsWith(".css"))) await page.addStyleTag({ content: await readFile(join(built, file), "utf8") });
  const names = await surfaces();
  expect(names).toContain("sheet-choices");
  const other = await page.evaluate(([all, corner]) => {
    const rules: CSSStyleRule[] = [];
    const read = (list: CSSRuleList) => {
      for (const rule of list) {
        if (rule instanceof CSSStyleRule) rules.push(rule);
        else if ("cssRules" in rule) read(rule.cssRules as CSSRuleList);
      }
    };
    for (const sheet of document.styleSheets) read(sheet.cssRules);
    const copy = () => {
      const box = document.body.appendChild(document.createElement("div"));
      box.innerHTML = corner;
      box.append(document.querySelector(".splicey")!.cloneNode(true));
      return { box, parts: [...box.querySelectorAll("*")] };
    };
    const [plain, inside] = [copy(), copy()];
    return all.flatMap((name) => {
      inside.box.className = `popover ${name}`;
      return rules.filter(({ selectorText }) => selectorText.includes(`.${name}`) && inside.parts.some((part, index) => part.matches(selectorText) && !plain.parts[index]!.matches(selectorText))).map(({ selectorText }) => selectorText);
    });
  }, [names, mark] as const);
  expect([...new Set(other)]).toEqual([]);
});

test("he keeps still in his corner, so that the page can rest", async ({ page }) => {
  await film(page);
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(({ playState }) => playState === "running").length)).toBe(0);
  // Its button is no surface that keeps the keys of the page to itself.
  await page.getByRole("button", { name: "Call Splicey" }).focus();
  await page.keyboard.press("?");
  await expect(page.locator("dialog[open]")).toBeVisible();
});
