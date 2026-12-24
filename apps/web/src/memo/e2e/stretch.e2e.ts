import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect, type Page, test } from "../../test/browser";
import { SAID } from "./said";
import { box, open, pretend, URL_ } from "./talk";

const PICTURES = join(import.meta.dirname, "../../../../../.run/memo");
const [ELON, SCARED, LAMP] = [SAID.length, SAID.length + 1, SAID.length + 2] as const;
const ELON_WORDS = /^This doesn['’]t look like Elon at all[.,] make sure we re[- ]?do this after we create his new puppet style\.$/i;

/* He pauses in the middle of a thought. The words are only right when all of the thought is heard at once. */

const say = (page: Page, index: number) => page.evaluate((each) => window.speak(each), index);

test("a thought with pauses in it is one sentence, once he lets go of the key", async ({ context, page, browserName }) => {
  await pretend(context);
  await open(page);
  await page.keyboard.down("Alt");
  await page.waitForFunction(() => window.isOpen());
  const said = say(page, ELON);
  // Words are there before he is done, and none of them is in his text yet.
  await expect(page.locator(".talk-draft")).toContainText(/Elon at all/);
  await expect(box(page)).toHaveValue("");
  await said;
  await page.screenshot({ path: join(PICTURES, `stretch-${browserName}-1-draft.png`) });
  const from = Date.now();
  await page.keyboard.up("Alt");
  await expect(box(page)).toHaveValue(ELON_WORDS);
  console.log(`${browserName}: all of it ${Date.now() - from} ms after he let go`);
  await expect(page.locator(".talk-draft")).toHaveCount(0);
  await page.screenshot({ path: join(PICTURES, `stretch-${browserName}-2-words.png`) });
});

test("a microphone that stays on waits for the end of a thought, and leaves alone what he typed", async ({ context, page }) => {
  await pretend(context);
  await open(page);
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  await page.waitForFunction(() => window.isOpen());
  const said = say(page, ELON);
  await expect(page.locator(".talk-draft")).toContainText(/Elon at all/);
  await box(page).pressSequentially("Typed. ");
  await said;
  await expect(box(page)).toHaveValue(new RegExp(`^Typed\\. ${ELON_WORDS.source.slice(1)}`, "i"));
  await say(page, 1);
  await expect(box(page)).toHaveValue(/puppet style\.\s+A man is talking to his fridge\.$/i);
  await page.getByRole("button", { name: "Stop listening" }).click();
});

for (const [index, words] of [[SCARED, /^Mark 1: It looks more scared than surprised\.$/i], [LAMP, /^Without a mark: He is in the kitchen\.\nMark 1: This lamp has to be much brighter\.$/i]] as const) {
  test(`Splicey gets all of it once, with the ring at its sentence: ${words.source}`, async ({ context, page }) => {
    await pretend(context);
    await context.addInitScript(() => localStorage.setItem("alm.splicey.on", "on"));
    const film = randomUUID();
    const ops = [{ op: "create", kind: "project", id: film, projectId: null, data: { type: "commercial", title: "The fridge", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } }];
    expect((await fetch(`${URL_()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ id: randomUUID(), label: "Seed", ops }) })).ok).toBe(true);
    await page.goto(`${URL_()}/projects`);
    await expect(page.getByRole("button", { name: "Call Splicey" })).toBeVisible();
    const asked: string[] = [];
    page.on("request", (request) => {
      const { type, input } = request.method() === "POST" && request.url().endsWith("/api/jobs") ? request.postDataJSON() : {};
      if (type === "crew" && input.context.step === "say") asked.push(input.prompt.split("\n\n")[0]);
    });
    await page.keyboard.down("Alt");
    await page.waitForFunction(() => window.isOpen());
    const said = say(page, index);
    // In the pause for the one, and in the middle of the second sentence for the other.
    await page.waitForTimeout(index === SCARED ? 1700 : 3100);
    await page.mouse.move(300, 300);
    await page.mouse.down();
    for (const [x, y] of [[380, 260], [460, 300], [460, 380], [380, 420], [300, 380], [302, 304]] as const) await page.mouse.move(x, y, { steps: 3 });
    await page.mouse.up();
    await said;
    await page.keyboard.up("Alt");
    await expect.poll(() => asked).toEqual([expect.stringMatching(words)]);
  });
}
