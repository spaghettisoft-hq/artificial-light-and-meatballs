import { randomUUID } from "node:crypto";
import { expect, test } from "../src/test/browser";
import { parseEntities } from "../src/protocol";
import { base } from "./studio";

type Step = { op: string; id: string } & Record<string, unknown>;

async function write(label: string, ops: Step[]): Promise<void> {
  const headers = { "Content-Type": "application/json", "X-ALM": "1" };
  const response = await fetch(`${base()}/api/changes`, { method: "POST", headers, body: JSON.stringify({ id: randomUUID(), label, ops }) });
  if (!response.ok) throw new Error(await response.text());
}

async function find(kind: string, isIt: (data: Record<string, unknown>) => boolean) {
  const response = await fetch(`${base()}/api/sync?scope=studio`);
  const all = parseEntities(((await response.json()) as { entities: unknown[] }).entities);
  return all.find((each) => each.kind === kind && !each.deleted && isIt(each.data as Record<string, unknown>));
}

test("one line makes a campaign, an idea finds its way into it, and a project leaves it when it moves", async ({ page }) => {
  const [radio, kettle, name] = [randomUUID(), randomUUID(), randomUUID().slice(0, 6)];
  const kit = (id: string, title: string): Step => ({ op: "create", kind: "brand", id, projectId: null, data: { name: `${title} ${name}`, version: 1, logoAssetIds: [], colors: [{ name: "Red", hex: "#CC0000" }], fonts: [], voice: "Dry.", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] } });
  await write("Seed", [kit(radio, "Radio"), kit(kettle, "Kettle")]);
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/products/${radio}`);
  await page.getByRole("textbox", { name: "Start a campaign" }).fill(`Grandmother ${name}: PG, nobody smokes`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Campaign name" })).toHaveValue(`Grandmother ${name}`);
  const campaign = () => find("campaign", (data) => data.name === `Grandmother ${name}`);
  await expect.poll(campaign).toMatchObject({ data: { productId: radio, brief: "PG, nobody smokes", tone: { rating: "PG" } } });

  // What he changes here is only this one's.
  await page.getByRole("button", { name: "Change voice here" }).click();
  await page.keyboard.type("Warm.");
  await expect.poll(async () => (await campaign())?.data).toMatchObject({ voice: "Warm." });
  await page.getByRole("button", { name: "G", exact: true }).click();
  await expect.poll(async () => (await campaign())?.data).toMatchObject({ tone: { rating: "G" } });

  await page.getByRole("button", { name: "New idea" }).click();
  await page.getByRole("textbox", { name: "A new idea" }).fill(`The button ${name}`);
  await expect(page.getByRole("button", { name: `What it is for: for Radio ${name}, Grandmother ${name}` })).toBeVisible();
  // The idea alone, and no writers.
  const off = page.getByRole("button", { name: "Starts right away" });
  if (await off.count()) await off.click();
  await page.keyboard.press("Tab");
  await page.getByRole("textbox", { name: "A new idea" }).press("Enter");
  const project = () => find("project", (data) => data.title === `The button ${name}`);
  await expect.poll(project).toMatchObject({ data: { brandId: radio, campaignId: (await campaign())?.id } });

  await page.goto(`${base()}/products/${radio}`);
  const film = page.locator("[data-film]", { hasText: `The button ${name}` });
  await film.hover();
  await film.getByRole("button", { name: /^More for/ }).click();
  await page.getByRole("menuitem", { name: `Move to Kettle ${name}` }).click();
  await expect.poll(async () => (await project())?.data).toMatchObject({ brandId: kettle });
  expect((await project())?.data).not.toHaveProperty("campaignId");
});
