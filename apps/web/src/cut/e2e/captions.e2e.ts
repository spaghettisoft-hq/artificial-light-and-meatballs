import { expect } from "../../test/browser";
import { CutFilm, test } from "./room";

test("a caption is typed where it is read, on the picture and in the list, and stays long enough", async ({ page }) => {
  const film = await CutFilm.find();
  await film.open(page);
  const cut = await film.freshCut(page);
  const captions = async () => (await film.cuts()).find(({ id }) => id === cut.id)?.data.captions ?? [];
  const before = await captions();
  await page.getByText("Captions", { exact: true }).click();
  const list = page.locator(".captions ol");
  await expect(list.getByRole("listitem")).toHaveCount(before.length);

  // On the picture.
  await page.getByRole("button", { name: /^Play from/ }).nth(2).click();
  await page.waitForTimeout(300);
  await page.keyboard.press("k");
  const caption = page.getByRole("textbox", { name: "Caption", exact: true });
  await expect(caption).toHaveText(before[2]?.text ?? "");
  await caption.click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Is it ready yet, or do I have to send somebody?");
  await expect(list.getByRole("listitem").nth(2).getByRole("textbox")).toHaveValue("Is it ready yet, or do I have to send somebody?");
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await captions())[2]?.text).toBe("Is it ready yet, or do I have to send somebody?");
  const [, , long] = await captions();
  // Seventeen letters a second, as far as the next one allows.
  expect(long?.frames).toBe(Math.min(67, (before[3]?.at ?? 0) - (before[2]?.at ?? 0)));
  expect((await captions()).toSpliced(2, 1)).toEqual(before.toSpliced(2, 1));

  // In the list, while another device writes the same one.
  const line = list.getByRole("listitem").nth(0).getByRole("textbox");
  await line.click();
  await film.patch(cut.id, { captions: (await captions()).map((each, index) => (index === 0 ? { ...each, text: "Theirs" } : each)) });
  await page.waitForTimeout(700);
  await expect(line).toHaveValue(before[0]?.text ?? "");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Mine");
  await page.keyboard.press("Enter");
  await expect(page.locator(".status-line")).toContainText("Your “Mine” replaced “Theirs”");
  await expect.poll(async () => (await captions())[0]?.text).toBe("Mine");
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await captions())[0]?.text).toBe("Theirs");
});
