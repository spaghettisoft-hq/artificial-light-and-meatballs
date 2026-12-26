import { expect, type Page, test } from "../src/test/browser";
import { docx, p, pdf } from "../src/test/documents";
import { base } from "./studio";

type Row = { id: string; kind: string; deleted: boolean; data: Record<string, unknown> };
const all = async (): Promise<Row[]> => ((await (await fetch(`${base()}/api/sync?scope=studio`)).json()) as { entities: Row[] }).entities;
const box = (page: Page) => page.getByRole("textbox", { name: "A new idea" });
const headings = (page: Page) => page.getByRole("textbox", { name: "Scene heading" }).evaluateAll((fields) => fields.map((field) => (field as HTMLTextAreaElement).value));
/** Everything the page asks of anybody but this computer. */
function strangers(page: Page): string[] {
  const asked: string[] = [];
  page.on("request", (request) => {
    const { protocol, hostname } = new URL(request.url());
    if (protocol.startsWith("http") && hostname !== "127.0.0.1" && hostname !== "localhost") asked.push(request.url());
  });
  return asked;
}

const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

test("an idea starts with a brief, which becomes a Brand Kit with a draft on its way", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  const asked = strangers(page);
  const name = `Lamps ${Math.random().toString(36).replace(/\d/g, "").slice(1, 8)}`;
  await page.goto(`${base()}/`);
  // Before a word is written, what it is can be something else, and nothing moves when the first word comes.
  await expect(page.getByRole("radio", { name: "Video / Film" })).toBeChecked();
  const height = () => page.locator(".idea").evaluate((element) => element.getBoundingClientRect().height);
  await page.evaluate(() => document.fonts.ready);
  const before = await height();
  await box(page).pressSequentially("A lamp hums");
  expect(await height()).toBe(before);
  await box(page).pressSequentially(` for ${name}`);
  await page.getByRole("button", { name: /^What it is for/ }).click();
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("menuitem", { name: "Upload a brief for a new Brand Kit" }).click();
  await (await choosing).setFiles([
    { name: `${name}_Brand-Guidelines_v2.docx`, mimeType: "", buffer: Buffer.from(docx(p("Dry &amp; warm.") + p("Never cruel."))) },
    { name: "felt.png", mimeType: "image/png", buffer: PIXEL },
  ]);
  await expect(page.getByRole("button", { name: `What it is for: for ${name}` })).toBeVisible();
  const kit = async () => (await all()).find((one) => one.kind === "brand" && one.data.name === name);
  await expect.poll(async () => ((await kit())?.data.lookAssetIds as string[] | undefined)?.length).toBe(1);
  const { id } = (await kit())!;
  await expect.poll(async () => (await all()).find((one) => one.kind === "job" && one.data.type === "kit" && (one.data.input as { productId: string }).productId === id)?.data.input).toEqual({ productId: id, brief: "Dry & warm.\nNever cruel." });
  await box(page).press("Enter");
  await expect(page).toHaveURL(/\/script$/);
  await expect.poll(async () => (await all()).find((one) => one.kind === "project" && one.data.idea === `A lamp hums for ${name}`)?.data).toMatchObject({ type: "commercial", brandId: id });
  expect(asked).toEqual([]);
});

const SCRIPT = ["INT. KITCHEN - NIGHT", "", "He listens to his fridge.", "", "DAVE", "Is it — ready?", "", "EXT. STREET - DAY", "", "It rains."];
const FILES = {
  "a Word document": { name: "pilot.docx", mimeType: "", buffer: () => Buffer.from(docx(SCRIPT.map((line) => p(line)).join(""))) },
  "a PDF": { name: "pilot.pdf", mimeType: "application/pdf", buffer: () => Buffer.from(pdf(`BT /F1 12 Tf 14 TL 72 720 Td ${SCRIPT.map((line) => `(${line.replace("—", "\\227")}) Tj T*`).join(" ")} ET`, { isPacked: true })) },
};
for (const [what, file] of Object.entries(FILES)) {
  test(`a script comes in from ${what} word for word, and one undo takes it back`, async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
    const asked = strangers(page);
    await page.goto(`${base()}/`);
    const idea = `A fridge ${Math.random().toString(36).slice(2, 9)}`;
    await box(page).pressSequentially(idea);
    await page.getByRole("button", { name: "Starts right away" }).click();
    await page.getByRole("button", { name: /^Capture/ }).click();
    const film = async () => (await all()).find((one) => one.kind === "project" && one.data.idea === idea)?.id;
    await expect.poll(film).toBeDefined();
    await page.goto(`${base()}/p/${await film()}/script`);
    const own = page.getByRole("region", { name: "I have a script" });
    const alm = page.getByRole("region", { name: "Build it with ALM" });
    await expect(alm.getByRole("textbox", { name: "The idea" })).toHaveValue(idea);
    // Side by side and equally large.
    const [left, right] = [await own.boundingBox(), await alm.boundingBox()];
    expect([left?.y, left?.width, left?.height]).toEqual([right?.y, right?.width, right?.height]);
    await own.locator("input").setInputFiles({ ...file, buffer: file.buffer() });
    await expect.poll(() => headings(page)).toEqual(["INT. KITCHEN - NIGHT", "EXT. STREET - DAY"]);
    const lines = page.getByRole("textbox", { name: "Line", exact: true });
    await expect(lines.first()).toHaveValue("Is it — ready?");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(own).toBeVisible();
    await expect(lines).toHaveCount(0);
    expect(asked).toEqual([]);
  });
}
