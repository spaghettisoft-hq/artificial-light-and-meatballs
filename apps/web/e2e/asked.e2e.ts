import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kill } from "../src/memo/e2e/talk";
import { parseEntities } from "../src/protocol";
import { type BrowserContext, expect, type Page, test } from "../src/test/browser";
import { base, launch } from "./studio";

/*
 * He sends something, the studio doesn't answer yet, and the browser is killed. What he sent is still on its
 * way, whole and once, and the field he wrote it in is empty.
 */

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== "chromium", "WebKit's processes cannot be told apart to kill them.");
});

let profile = "";
let context: BrowserContext | undefined;
test.beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), "alm-kill-"));
});
test.afterEach(async () => {
  await context?.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
});

type Launch = { chromium: Parameters<typeof launch>[0] };
async function open(playwright: Launch, address: string): Promise<{ page: Page; context: BrowserContext }> {
  context = await launch(playwright.chromium, profile);
  const page = await context.newPage();
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(base() + address);
  return { page, context };
}
async function die(): Promise<void> {
  kill(profile);
  await context?.close().catch(() => undefined);
}

async function film(): Promise<string> {
  const id = randomUUID();
  const ops = [
    { op: "create", kind: "project", id, projectId: null, data: { type: "commercial", title: "The fridge", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } },
    { op: "create", kind: "scene", id: randomUUID(), projectId: id, data: { order: "a0", title: "Kitchen", status: "open", action: "A fridge.", sound: "" } },
  ];
  for (const op of ops) {
    const made = await fetch(`${base()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ id: randomUUID(), label: "Seed", ops: [op] }) });
    if (!made.ok) throw new Error(await made.text());
  }
  return id;
}
async function asked(id: string): Promise<unknown[]> {
  const response = await fetch(`${base()}/api/sync?scope=project&project=${id}`);
  return parseEntities(((await response.json()) as { entities: unknown[] }).entities).flatMap((one) => (one.kind === "job" ? [one.data.input.prompt ?? one.data.type] : []));
}
/** Long enough for anything that would still go out a second time. */
const calm = (page: Page) => page.waitForTimeout(1500);

const note = (page: Page) => page.getByRole("textbox", { name: "What should change in Kitchen" });

for (const hasIt of [false, true]) {
  test(`a note on a card, when the studio ${hasIt ? "has it and the page never heard" : "never got it"}`, async ({ playwright }) => {
    const id = await film();
    const { page, context } = await open(playwright, `/p/${id}/rough-cut`);
    await note(page).click();
    await page.keyboard.type("Make it rain.", { delay: 20 });
    await context.route("**/api/jobs", async (route) => void (hasIt && (await route.fetch())));
    await page.keyboard.press("Enter");
    await expect(note(page)).toHaveValue("");
    if (hasIt) await expect.poll(() => asked(id)).toHaveLength(1);
    await page.waitForTimeout(100);
    await die();
    expect(await asked(id)).toHaveLength(hasIt ? 1 : 0);
    const { page: after } = await open(playwright, `/p/${id}/rough-cut`);
    await expect.poll(() => asked(id)).toEqual(["Make it rain."]);
    await calm(after);
    expect(await asked(id)).toEqual(["Make it rain."]);
    await expect(note(after)).toHaveValue("");
  });
}

test("a wish to the crew", async ({ playwright }) => {
  const id = await film();
  const { page, context } = await open(playwright, `/p/${id}/script`);
  const field = (one: Page) => one.getByRole("textbox", { name: "Ask the crew" });
  const show = async (one: Page) => {
    await one.getByRole("button", { name: "The crew" }).click();
    await expect(field(one)).toBeVisible();
  };
  await show(page);
  await context.route("**/api/jobs", () => undefined);
  await field(page).click();
  await page.keyboard.type("Cut the second joke.", { delay: 20 });
  await page.keyboard.press("Enter");
  await expect(field(page)).toHaveValue("");
  await page.waitForTimeout(100);
  await die();
  const { page: after } = await open(playwright, `/p/${id}/script`);
  await expect.poll(() => asked(id)).toEqual(["Cut the second joke."]);
  if (!(await field(after).isVisible())) await show(after);
  await expect(field(after)).toHaveValue("");
});

test("an idea, and the run that starts with it", async ({ playwright }) => {
  const { page, context } = await open(playwright, "/");
  await context.route("**/api/jobs", () => undefined);
  await page.getByRole("textbox", { name: "A new idea" }).fill(`A lamp hums ${randomUUID().slice(0, 6)}`);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/p\/[^/]+\/script/);
  const id = /\/p\/([^/]+)\//.exec(page.url())?.[1] ?? "";
  await page.waitForTimeout(100);
  await die();
  const { page: after } = await open(playwright, "/");
  await expect.poll(() => asked(id)).toEqual(["pitch"]);
  await calm(after);
  expect(await asked(id)).toEqual(["pitch"]);
  await expect(after.getByRole("textbox", { name: "A new idea" })).toHaveValue("");
});
