import { randomUUID } from "node:crypto";
import { expect, test } from "../src/test/browser";
import { type Entity, parseEntities } from "../src/protocol";
import { base } from "./studio";

/** Everything the studio knows about one film, what was deleted too. */
async function film(id: string): Promise<Entity[]> {
  const response = await fetch(`${base()}/api/sync?scope=project&project=${id}&since=1`);
  return parseEntities(((await response.json()) as { entities: unknown[] }).entities);
}

test("Cmd+Z after Return ends the run, takes the film away and gives the words back", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/`);
  const box = page.getByRole("textbox", { name: "A new idea" });
  const idea = `A lamp hums ${randomUUID().slice(0, 6)}`;
  await box.fill(idea);
  await box.press("Enter");
  await expect(page).toHaveURL(/\/p\/[^/]+\/script/);
  const id = /\/p\/([^/]+)\//.exec(page.url())?.[1] ?? "";
  const job = async () => (await film(id)).flatMap((one) => (one.kind === "job" ? [one.data.status] : []));
  await expect.poll(job).toEqual(["queued"]);
  // The writers sit down, and sign for it.
  const pitch = { op: "create", kind: "pitch", id: randomUUID(), projectId: id, data: { round: 1, writer: { vendor: "anthropic", model: "m" }, title: "Hum", premise: "", lines: [{ id: "a", text: "It hums in B flat.", kept: false }], why: "", status: "writing" } };
  const wrote = await fetch(`${base()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1", "X-ALM-Agent": "Writers" }, body: JSON.stringify({ id: randomUUID(), label: "Writers started", ops: [pitch] }) });
  expect(wrote.ok).toBe(true);
  await expect(page.locator(".hold-seat").first()).toContainText("It hums in B flat.");

  await page.keyboard.press("ControlOrMeta+z");
  await expect(box).toHaveValue(idea);
  await expect(box).toBeFocused();
  // He goes on where he was.
  await page.keyboard.type(", softly");
  await expect(box).toHaveValue(`${idea}, softly`);
  await expect.poll(job).toEqual(["cancelled"]);
  await expect.poll(async () => (await film(id)).find((one) => one.id === id)?.deleted).toBe(true);
  await page.reload();
  await expect(box).toHaveValue(`${idea}, softly`);
});
