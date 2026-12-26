import { randomUUID } from "node:crypto";
import { expect, test } from "../src/test/browser";
import { base, Studio } from "./studio";

test("a card on the wall has its words by the time he can see it, or works in it", async ({ context }) => {
  const studio = await Studio.create(1);
  const scenes = Array.from({ length: 59 }, (_, index) => ({ id: randomUUID(), order: `b${String(index).padStart(2, "0")}1`, number: index + 2 }));
  const ops = scenes.flatMap(({ id, order, number }) => [
    { op: "create", kind: "scene", id, projectId: studio.project, data: { order, title: `Scene ${number}`, status: "open", action: "", sound: "" } },
    {
      op: "create",
      kind: "beat",
      id: randomUUID(),
      projectId: studio.project,
      data: { sceneId: id, order: "a0", line: `Words of ${number}.`, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] },
    },
  ]);
  await studio.write("More scenes", ops);
  const page = await context.newPage();
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${studio.project}/rough-cut`);
  const card = (number: number) => page.locator("[data-card]").nth(number - 1);
  await expect(card(2).getByLabel("Line", { exact: true })).toHaveValue("Words of 2.");
  await expect(page.locator("[data-card]")).toHaveCount(60);
  // Not all of them, or the wall is slow to open again.
  expect(await page.getByLabel("Line", { exact: true }).count()).toBeLessThan(45);

  // The number goes to the card, and E goes into its words.
  await page.keyboard.type("60");
  await page.keyboard.press("e");
  await expect(card(60).getByLabel("Line", { exact: true })).toBeFocused();
  await page.keyboard.type(" And more");
  await expect(card(60).getByLabel("Line", { exact: true })).toHaveValue("Words of 60. And more");

  await card(30).scrollIntoViewIfNeeded();
  await expect(card(30).getByLabel("Line", { exact: true })).toHaveValue("Words of 30.");
  // Lying down, a card is as tall as its words, so all of them are there.
  await page.getByRole("radio", { name: "Outline" }).check({ force: true });
  await expect(page.getByLabel("Line", { exact: true })).toHaveCount(60);
});

test("a link to a scene opens it on a device that never had the film", async ({ browser }) => {
  const studio = await Studio.create(1);
  const scenes = Array.from({ length: 9 }, (_, index) => ({ id: randomUUID(), order: `b${index}1`, title: `Scene ${index + 2}` }));
  await studio.write("More scenes", scenes.flatMap(({ id, order, title }) => [
    { op: "create", kind: "scene", id, projectId: studio.project, data: { order, title, status: "open", action: "", sound: "" } },
    { op: "create", kind: "beat", id: randomUUID(), projectId: studio.project, data: { sceneId: id, order: "a0", line: `Words of ${title}.`, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } },
  ]));
  const asked = scenes[5]!;
  for (const room of ["board?open=scene&", "write?"]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
    await page.goto(`${base()}/p/${studio.project}/${room}scene=${asked.id}`);
    // Its frame is in the address once the playhead is there.
    await expect(page).toHaveURL(/[?&]f=[1-9]/);
    expect(new URL(page.url()).searchParams.get("scene")).toBe(asked.id);
    if (room.startsWith("board")) await expect(page.getByRole("article", { name: asked.title })).toBeVisible();
    await context.close();
  }
});
