import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { Recipe } from "../../protocol";
import { expect, type Page } from "../../test/browser";
import { button, heading, type Outside, type Studio, test, type Worker } from "./studio";

const LINE = "Nobody touched the last meatball.";
const scene = (title: string, line: string) => ({
  title, action: "The cat looks away.", sound: "", place: "Kitchen", camera: "Close on the cat, holding still.", who: ["Cat"],
  beats: [{ speaker: "Cat", line, action: "", pause: 0.5, seconds: 0 }],
});
const TWO = {
  looks: [{ name: "Cat", look: "A gray cat with sauce on its chin.", clothes: "None.", isReal: false }], places: [{ name: "Kitchen", look: "A small kitchen with a red table.", seating: "" }],
  scenes: [scene("The denial", "I was asleep."), scene("The chin", "That is lipstick.")],
};
const GROWN = [LINE, "I was asleep.", "That is lipstick."];

/** The first two steps, which ask nobody. */
async function begin(page: Page, studio: Studio): Promise<void> {
  await page.goto(studio.url);
  await button(page, /^Use this one/).click();
  await heading(page, "Move in on it.");
  await button(page, /^The picture\./).click({ position: { x: 300, y: 200 } });
  await button(page, /^Continue/).click();
  await heading(page, "Grow it to three scenes.");
  await expect.poll(async () => (await studio.place())?.at).toBe("writer");
  await expect.poll(async () => (await studio.line())?.move !== undefined).toBe(true);
}

/** Their own scene as the studio has it, with the number of times that anybody changed it. */
async function firstScene(studio: Studio) {
  const scenes = (await studio.inFilm("scene")).toSorted((a, b) => (a.data.order < b.data.order ? -1 : 1));
  const beats = (await studio.inFilm("beat")).filter(({ data }) => data.sceneId === scenes[0]?.id);
  return JSON.stringify([scenes[0], beats]);
}
async function script(studio: Studio): Promise<{ lines: string[]; titles: string[] }> {
  const scenes = (await studio.inFilm("scene")).toSorted((a, b) => (a.data.order < b.data.order ? -1 : 1));
  const beats = await studio.inFilm("beat");
  return { titles: scenes.map(({ data }) => data.title), lines: scenes.flatMap(({ id }) => beats.filter(({ data }) => data.sceneId === id).map(({ data }) => data.line)) };
}
const mood = (page: Page) => page.locator(".projectionist");

test("a writer who is signed in here adds two scenes, and their own stays as it is", async ({ page, studio, worker }) => {
  await begin(page, studio);
  await worker.agents.play([{ tool: "claude", say: TWO, waitFor: "written" }, { fail: "Nobody asked for this one." }]);
  const before = await firstScene(studio);
  await expect(page.getByRole("radio", { name: "Claude" })).toBeChecked();
  await expect(page.locator(".welcome-sent")).toContainText("Claude gets the words of this film");
  await expect(mood(page)).toHaveAttribute("data-state", "waiting");
  // Return sends nothing to anybody.
  await page.keyboard.press("Enter");
  expect(await studio.jobs("write")).toEqual([]);
  await button(page, "Have Claude write them").click();
  await expect(page.getByRole("status").filter({ hasText: "Claude is writing two scenes" })).toBeVisible();
  await expect(mood(page)).toHaveAttribute("data-state", "projecting");

  // Gone and back in the middle of it, it is the same work.
  await page.reload();
  await expect(page.getByRole("status").filter({ hasText: "Claude is writing two scenes" })).toBeVisible();
  await expect(button(page, /^Have .* write them/)).toHaveCount(0);
  await worker.agents.release("written");
  await expect(page.getByText("Two new scenes are in your film.")).toBeVisible();
  await expect(mood(page)).toHaveAttribute("data-state", "done");

  expect(await firstScene(studio)).toBe(before);
  expect(await script(studio)).toEqual({ lines: GROWN, titles: ["", "The denial", "The chin"] });
  expect(await studio.jobs("write")).toHaveLength(1);
  const asked = await worker.agents.requests();
  expect(asked.map(({ tool, pictures }) => [tool, pictures])).toEqual([["claude", 0]]);

  await page.keyboard.press("Enter");
  await heading(page, "This is your rough cut.");
  await expect(page.getByRole("textbox", { name: "Line" })).toHaveCount(3);
  // Claude can't draw, so all three play with their picture, and nobody is there to draw.
  await expect(page.getByText("Stand-in")).toHaveCount(2);
  await expect(button(page, /^Draw it/)).toHaveCount(0);
  await expect(page.locator(".alm-stage-picture img").first()).toBeVisible();
  expect((await studio.place())?.passed).toEqual([]);
});

test("a worker that dies in the middle leaves three scenes in the end, and not five", async ({ page, studio, worker }) => {
  await begin(page, studio);
  const before = await firstScene(studio);
  await worker.agents.play([{ tool: "claude", hang: true, once: true }, { tool: "claude", say: TWO }]);
  await button(page, "Have Claude write them").click();
  await expect.poll(async () => (await worker.agents.requests()).length).toBe(1);
  await worker.kill();
  studio.expireLeases();
  await worker.start();
  await expect(page.getByText("Two new scenes are in your film.")).toBeVisible({ timeout: 30_000 });
  expect(await script(studio)).toEqual({ lines: GROWN, titles: ["", "The denial", "The chin"] });
  expect(await firstScene(studio)).toBe(before);
  const [job, ...more] = await studio.jobs("write");
  expect([job?.data.status, job?.data.attempt, more]).toEqual(["succeeded", 2, []]);
});

/** Says it the way OpenAI does. 10,000 tokens read at $8 for a million and 5,000 written at $40, which is 28 cents. */
function sayAsOpenAi(response: ServerResponse): void {
  const usage = { prompt_tokens: 10_000, completion_tokens: 5_000, total_tokens: 15_000 };
  const events = [{ choices: [{ delta: { content: JSON.stringify(TWO) }, finish_reason: null }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }, { choices: [], usage }];
  response.writeHead(200, { "content-type": "text/event-stream" }).end(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
}

test("an API key needs a cap first, stops at it, and nobody else writes instead", async ({ page, studio, outside, worker }) => {
  await begin(page, studio);
  await worker.agents.play([{ say: TWO }]);
  outside.answer = sayAsOpenAi;
  await page.getByText("Somebody else").click();
  await page.getByRole("radio", { name: "OpenAI API" }).check();
  const write = button(page, "Have OpenAI API write them");
  await expect(write).toBeDisabled();
  const key = `sk-made-up-${randomUUID()}`;
  await page.getByLabel("API key for OpenAI API").fill(key);
  await page.keyboard.press("Enter");
  await expect(button(page, "Replace OpenAI API")).toBeVisible();
  await expect(write).toBeDisabled();
  await page.getByLabel("Monthly cap for OpenAI API").fill("0.01");
  await page.keyboard.press("Enter");
  await expect(write).toBeEnabled();
  expect(outside.to("openai")).toEqual([]);

  await write.click();
  await expect(page.getByRole("status").filter({ hasText: /has \$0\.01 left/ })).toBeVisible();
  await expect(page.getByRole("radio", { name: "OpenAI API" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "OpenAI API" })).toBeChecked();
  expect(outside.to("openai")).toEqual([]);
  expect(await worker.agents.requests()).toEqual([]);
  expect((await script(studio)).lines).toEqual([LINE]);
  expect(await studio.cap("openai")).toMatchObject({ spentHundredths: 0, reservedHundredths: 0 });

  // With room under it, the same press asks once.
  await page.getByLabel("Monthly cap for OpenAI API").fill("5");
  await page.keyboard.press("Enter");
  await expect(page.getByText("$5.00/month")).toBeVisible();
  await write.click();
  await expect(page.getByText("Two new scenes are in your film.")).toBeVisible({ timeout: 30_000 });
  expect(outside.to("openai").map(({ path }) => path)).toEqual(["/chat/completions"]);
  expect(await studio.cap("openai")).toMatchObject({ spentHundredths: 28, reservedHundredths: 0 });
  expect((await script(studio)).lines).toEqual(GROWN);
});

test("without the final take they are on Home with a film that plays, and nothing was asked or bought", async ({ page, studio, outside, worker }) => {
  await begin(page, studio);
  await button(page, "I’ll write them").click();
  await heading(page, "This is your rough cut.");
  await button(page, /^This is the shot/).click();
  await heading(page, "Shoot the final take.");
  await button(page, "Skip for now").click();
  await expect(page).toHaveURL(`${studio.url}/`);
  await expect.poll(studio.place).toMatchObject({ status: "done", passed: ["writer", "shoot"] });
  for (const type of ["write", "quote", "generate", "draw"]) expect(await studio.jobs(type), type).toEqual([]);
  expect(await studio.all("approval")).toEqual([]);
  expect([outside.to("openai"), outside.to("fal"), worker.higgsfield(), await worker.agents.requests()]).toEqual([[], [], [], []]);
  await page.getByRole("link", { name: "My first film" }).first().click();
  await expect(page.locator(".stage img").first()).toBeVisible();
});

type Seller = {
  label: string;
  price: RegExp;
  connect: (page: Page) => Promise<void>;
  /** What it was asked before anything is bought, and the prompt of every order that costs money. */
  asked: (on: { worker: Worker; outside: Outside }) => number;
  orders: (on: { worker: Worker; outside: Outside }) => unknown[];
  /** Whether a price is asked for there, or worked out on this computer. */
  prices: boolean;
};
const SELLERS: Seller[] = [
  {
    label: "Higgsfield", price: /^Approve 18\.75 credits$/, prices: true,
    connect: async (page) => expect(page.getByRole("heading", { name: "Higgsfield is connected" })).toBeVisible(),
    asked: ({ worker }) => worker.higgsfield().filter(([what, does]) => what === "generate" && does === "cost").length,
    orders: ({ worker }) => worker.higgsfield().filter(([what, does]) => what === "generate" && does === "create").map((args) => args[args.indexOf("--prompt") + 1]),
  },
  {
    label: "fal.ai", price: /^Approve \$\d+\.\d\d$/, prices: false,
    connect: async (page) => {
      await page.getByRole("radio", { name: "fal.ai" }).check();
      await expect(button(page, "Get the price")).toBeDisabled();
      await page.getByLabel("API key for fal.ai").fill(`made-up-${randomUUID()}`);
      await page.keyboard.press("Enter");
      await expect(page.getByRole("heading", { name: "fal.ai is connected" })).toBeVisible();
    },
    asked: () => 0,
    orders: ({ outside }) => outside.to("fal").map(({ body }) => body.prompt),
  },
];

test("a question whose yes never got there is asked again after a reload, and is worth nothing for other words", async ({ page, studio, worker }) => {
  test.setTimeout(150_000);
  await begin(page, studio);
  await button(page, "I’ll write them").click();
  await button(page, /^This is the shot/).click();
  const prompt = page.getByRole("textbox", { name: "Prompt for this scene" });
  await prompt.fill("The cat blinks once.");
  await button(page, "Get the price").click();
  // The page goes away right between the question and the yes.
  await page.route("**/api/approvals/*/decide", (route) => route.abort());
  const approve = page.getByRole("dialog").getByRole("button", { name: "Approve 18.75 credits" });
  await approve.click({ timeout: 45_000 });
  await expect.poll(async () => (await studio.all("approval")).map(({ data }) => data.status)).toEqual(["requested"]);
  await expect(button(page, "Review 18.75 credits")).toBeVisible();
  await page.reload();
  await page.unroute("**/api/approvals/*/decide");
  // The camera moves in this shot, so two of its pictures were cut for the price. It is still the same shot.
  await expect(approve).toBeEnabled();
  await expect(page.locator(".approve-prompt")).toContainText("The cat blinks once.");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(button(page, "Review 18.75 credits")).toBeVisible();

  await prompt.fill("The cat stares.");
  await expect(page.getByText("You changed it since it was priced, so it needs a new price.")).toBeVisible();
  await expect(button(page, /^Review/)).toHaveCount(0);
  await page.reload();
  await expect(button(page, "Get the price")).toBeEnabled();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await button(page, "Get the price").click();
  await expect(approve).toBeEnabled({ timeout: 45_000 });
  await expect(page.locator(".approve-prompt")).toContainText("The cat stares.");
  await expect.poll(async () => (await studio.all("approval")).map(({ data }) => data.status)).toEqual(["declined"]);
  expect(worker.higgsfield().filter(([what, does]) => what === "generate" && does === "create")).toEqual([]);
});

for (const { label, price, connect, asked, orders, prices } of SELLERS) {
  test(`the final take at ${label} is what was read, is sent once, and is never sent again`, async ({ page, studio, outside, worker }) => {
    test.setTimeout(150_000);
    const on = { worker, outside };
    // It took the order, and nobody ever hears so.
    outside.answer = (response) => void response.destroy();
    await begin(page, studio);
    await button(page, "I’ll write them").click();
    await button(page, /^This is the shot/).click();
    await heading(page, "Shoot the final take.");
    await connect(page);
    const prompt = page.getByRole("textbox", { name: "Prompt for this scene" });
    await prompt.fill("The cat blinks once.\nSauce drips.  Slowly.");
    await expect(page.locator(".welcome-sent")).toContainText(prices ? `“Get the price” sends ${label} the prompt above and these 2 pictures, as small copies` : `sends nothing. Only if you approve the price does ${label} get the prompt above and these 2 pictures, as small copies`);
    // Return isn't a yes to that either.
    await page.getByRole("heading", { level: 1 }).click();
    await page.keyboard.press("Enter");
    expect([worker.higgsfield(), outside.to("fal"), await studio.jobs("quote")]).toEqual([[], [], []]);

    const dialog = page.getByRole("dialog", { name: "Shoot the final take" });
    const approve = dialog.getByRole("button", { name: /^Approve/ });
    const locked = () => dialog.locator(".approve-prompt").evaluate((element) => element.textContent);
    await button(page, "Get the price").click();
    await expect(approve).toHaveText(price, { timeout: 45_000 });
    await expect(approve).toBeEnabled();
    const first = await locked();
    expect(first).toContain("The cat blinks once.\nSauce drips.  Slowly.");
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    expect(asked(on)).toBe(prices ? 1 : 0);

    // The page goes away with the question open, and the same one is there again.
    await page.reload();
    await expect(approve).toHaveText(price);
    expect(await locked()).toBe(first);
    expect(await studio.jobs("quote")).toHaveLength(1);
    expect(asked(on)).toBe(prices ? 1 : 0);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(button(page, /^Review/)).toBeVisible();

    // Other words need another price before there is anything to say yes to.
    await prompt.fill("The cat stares.\n\nNobody moves.");
    await expect(button(page, /^Review/)).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await button(page, "Get the price").click();
    await expect(approve).toHaveText(price, { timeout: 45_000 });
    const second = await locked();
    expect(second).toContain("The cat stares.\n\nNobody moves.");
    expect(second).not.toContain("blinks");
    expect(orders(on)).toEqual([]);
    expect(await studio.all("approval")).toEqual([]);

    await approve.click();
    await expect(page.getByText("so ALM won’t send it again")).toBeVisible({ timeout: 45_000 });
    // To the last byte what they read, in what was sent, what was priced and what is kept.
    expect(orders(on)).toEqual([second]);
    const [paid, ...more] = await studio.jobs("generate");
    expect([paid?.data.paid?.state, more]).toEqual(["unknown", []]);
    const quotes = await studio.jobs("quote");
    const priced = quotes.find(({ id }) => id === paid?.data.input.quoteId)?.data.input.items as { recipe: Recipe }[];
    const { costCenticredits: _, ...sent } = paid?.data.input.recipe as Recipe;
    expect(sent).toEqual(priced[0]?.recipe);
    const [approval] = await studio.all("approval");
    expect(approval?.data.capCenticredits).toBe(paid?.data.paid?.quoteCenticredits);

    // Neither a reload nor another worker sends it again, and only they can say what it cost.
    await worker.kill();
    studio.expireLeases();
    await worker.start();
    await page.reload();
    await expect(page.getByText("so ALM won’t send it again")).toBeVisible();
    await expect(button(page, "It never charged")).toBeVisible();
    await expect(button(page, /price|approve|again|review/i)).toHaveCount(0);
    await page.waitForTimeout(3_000);
    expect(orders(on)).toEqual([second]);
    expect(await studio.jobs("generate")).toHaveLength(1);
    expect(await studio.jobs("quote")).toHaveLength(2);
  });
}
