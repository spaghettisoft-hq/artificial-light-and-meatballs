import { randomUUID } from "node:crypto";
import { type Entity, type EntityOf, newId, parseEntities } from "../src/protocol";
import { expect, type Page, test } from "../src/test/browser";
import { base } from "./studio";
import { takeTurns } from "./turn";

/* The screen while they write, in the real app. This test is the writers, and it starts the jobs that they would. */

takeTurns();

const SAID = [["Nonna", "Who puts a kettle on for soup?"], ["Neighbor", "I heard there was a spoon, and I came as fast as the stairs let me."], ["Nonna", "There are two spoons in here."]] as const;

async function post(path: string, body: unknown): Promise<void> {
  const response = await fetch(base() + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1", "X-ALM-Agent": "Writers" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
}
const write = (ops: object[]) => post("/api/changes", { id: randomUUID(), label: "Write", ops });

async function film(page: Page): Promise<string> {
  const id = randomUUID();
  // The test of the settings leaves only two.
  const all = await fetch(`${base()}/api/settings`, { method: "PATCH", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ writers: null }) });
  expect(all.ok).toBe(true);
  await post("/api/changes", { id: randomUUID(), label: "Seed", ops: [{ op: "create", kind: "project", id, projectId: null, data: { type: "commercial", title: "Soup", idea: "Soup.", stage: "idea", workspace: "studio", fps: 24, aspect: "16:9", archived: false } }] });
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${id}/script`);
  await page.getByRole("button", { name: "Start the writers" }).click();
  return id;
}

/** The run that he started, once the studio has it. */
async function runOf(project: string): Promise<string> {
  let found: EntityOf<"job"> | undefined;
  await expect.poll(async () => {
    const response = await fetch(`${base()}/api/sync?scope=studio`);
    const all = parseEntities(((await response.json()) as { entities: Entity[] }).entities);
    found = all.find((one): one is EntityOf<"job"> => one.kind === "job" && one.projectId === project);
    return found?.data.type;
  }).toBe("pitch");
  return String(found?.data.input.run);
}

const take = (project: string, vendor: string, lines: number, status: "writing" | "ready") => {
  const id = newId();
  return { op: "create", kind: "pitch", id, projectId: project, data: { round: 1, writer: { vendor, model: "test" }, title: "Soup", premise: "", why: "", status, lines: SAID.slice(0, lines).map(([speaker, text], index) => ({ id: `${id}-${index}`, speaker, text, kept: false })) } };
};

/** One scene for each line, all in one change. */
const scenes = (project: string, script?: string) => write(SAID.flatMap(([speaker, line], index) => {
  const id = newId();
  return [
    { op: "create", kind: "scene", id, projectId: project, data: { order: `a${index}`, title: `Scene ${index + 1}`, status: "open", action: "", sound: "" } },
    { op: "create", kind: "beat", id: newId(), projectId: project, data: { sceneId: id, order: "a0", speaker, line, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], ...(script && { from: { pitchId: script, lineId: `line-${index}` } }) } },
  ];
}));

/** How much of the drawing there is, in thousandths of the window. */
const inked = (page: Page) => page.locator(".hold-ink").evaluate((canvas: HTMLCanvasElement) => {
  const { data } = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
  let lit = 0;
  for (let index = 3; index < data.length; index += 4) if ((data[index] ?? 0) > 20) lit += 1;
  return (lit / (data.length / 4)) * 1000;
});

test("he reads along, and what they wrote lands in the script by itself", async ({ page }) => {
  const project = await film(page);
  const run = await runOf(project);
  await expect(page.locator(".hold-seat")).toHaveCount(3);
  await expect.poll(() => inked(page)).toBeGreaterThan(0.5);
  await write([take(project, "anthropic", 2, "writing"), take(project, "openai", 3, "ready"), take(project, "google", 1, "ready")]);
  await expect(page.locator(".hold-seat").first()).toContainText("as fast as the stairs let me.");
  await page.getByRole("button", { name: "Read all of what GPT wrote" }).click();
  const whole = page.getByRole("dialog", { name: "What GPT wrote" });
  await expect(whole.getByText("There are two spoons in here.")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(whole).toHaveCount(0);

  const job = newId();
  await post("/api/jobs", { id: job, type: "write", projectId: project, input: { from: "drafts", round: 1, run } });
  await expect(page.locator(".hold-editor")).toBeVisible();
  // The script has the time of its job in its id, as the worker makes it.
  const script = `${job.slice(0, 13)}${newId().slice(13)}`;
  const lines = SAID.map(([speaker, text], index) => ({ id: `line-${index}`, speaker, text, kept: false, part: "p1", from: "editor" }));
  await write([{ op: "create", kind: "pitch", id: script, projectId: project, data: { round: 1, writer: { vendor: "openai", model: "test" }, title: "Soup", premise: "", why: "", status: "writing", madeFrom: [], outline: ["The kettle", "Two spoons"], parts: [{ id: "p1", name: "The kettle", what: "", rows: [] }], lines } }]);
  await expect(page.locator(".hold-version")).toContainText("GPT, part 2 of 2");
  await expect(page.locator(".hold-picked")).toContainText("There are two spoons in here.");
  const cut = [{ title: "The kettle", camera: "Close on the lid.", lines: ["line-0", "line-1"] }];
  await write([{ op: "patch", id: script, baseRev: 1, patch: { status: "ready", scenes: cut } }]);
  await expect(page.locator(".hold-version")).toContainText("Cutting scene 2");
  await expect(page.locator(".hold-scene")).toHaveText("1The kettleClose on the lid.");
  await scenes(project, script);
  await expect(page.locator(".write-page[data-landing]")).toHaveCount(1);
  // Nothing waits for it: the page is there and only covered.
  await expect(page.locator(".write-page [data-scene]")).toHaveCount(3);
  await expect(page.locator(".hold")).toHaveCount(0);
  await expect(page.locator(".write-page")).toHaveCSS("opacity", "1");
  await expect(page.locator(".hold-ink")).toHaveCount(0);
  // Nobody sent him anywhere. The picture and the filmstrip are there now, and he can go on writing.
  await expect(page).toHaveURL(new RegExp(`/p/${project}/script`));
  await expect(page.locator(".stage")).toHaveCSS("opacity", "1");
  await expect(page.locator(".alm-strip")).toBeVisible();
  const line = page.getByRole("textbox", { name: "Line" }).first();
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Nobody.");
  await expect(line).toHaveValue("Who puts a kettle on for soup? Nobody.");

  await page.reload();
  await expect(page.locator(".write-page [data-scene]")).toHaveCount(3);
  await expect(page.locator(".hold")).toHaveCount(0);
  await page.goto(`${base()}/p/${project}/rough-cut`);
  await expect(page.locator("[data-card]")).toHaveCount(3);
  await expect(page.locator(".hold")).toHaveCount(0);
});

test("any press ends the way to the page", async ({ page }) => {
  const project = await film(page);
  const run = await runOf(project);
  await write([take(project, "openai", 3, "ready")]);
  await post("/api/jobs", { id: newId(), type: "write", projectId: project, input: { from: "drafts", round: 1, run } });
  await expect(page.locator(".hold-editor")).toBeVisible();
  await scenes(project);
  await expect(page.locator(".write-page[data-landing='covered']")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(page.locator(".hold")).toHaveCount(0, { timeout: 500 });
  await expect(page.locator(".write-page[data-landing]")).toHaveCount(0);
});

test("a stopped run keeps what is there, and one press goes on", async ({ page }) => {
  const project = await film(page);
  await runOf(project);
  await write([take(project, "anthropic", 2, "writing")]);
  await expect(page.locator(".hold-seat").first()).toContainText("as fast as the stairs let me.");
  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("Stopped. What they wrote is still here.")).toBeVisible();
  await expect(page.locator(".hold-seat").first()).toContainText("as fast as the stairs let me.");
  await page.getByRole("button", { name: "Go on" }).click();
  await expect(page.locator(".hold-seat")).toHaveCount(3);
  await expect(page.locator(".hold-far").first()).toContainText("Waiting for a turn");
});
