import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type BrowserContext, expect, type Page, test } from "../../test/browser";
import { SAID } from "./said";
import { pretend, URL_ } from "./talk";

const HEADERS = { "X-ALM": "1", "Content-Type": "application/json" };
async function post(path: string, body: object): Promise<Record<string, unknown>> {
  const response = await fetch(`${URL_()}${path}`, { method: "POST", headers: HEADERS, body: JSON.stringify(body) });
  expect(response.ok, await response.clone().text()).toBe(true);
  return (await response.json()) as Record<string, unknown>;
}

/** A film in which ALM talks for about a quarter of a minute. */
async function newFilm(): Promise<string> {
  const wav = await readFile(join(process.env.ALM_E2E_VOICES ?? "", `${SAID.length}.wav`));
  const facts = { sha256: createHash("sha256").update(wav).digest("hex"), bytes: wav.length, name: "line.wav", mime: "audio/wav", workspace: "studio", rights: "cleared" };
  const { assetId, uploadId } = await post("/api/uploads", facts);
  const voiceAssetId = assetId ?? ((await (await fetch(`${URL_()}/api/uploads/${String(uploadId)}`, { method: "PATCH", headers: { "X-ALM": "1", "Upload-Offset": "0", "Content-Type": "application/octet-stream" }, body: new Uint8Array(wav) })).json()) as { assetId: string }).assetId;
  const [film, scene] = [randomUUID(), randomUUID()];
  await post("/api/changes", { id: randomUUID(), label: "A film", ops: [
    { op: "create", kind: "project", id: film, projectId: null, data: { type: "commercial", title: "The printer", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } },
    { op: "create", kind: "scene", id: scene, projectId: film, data: { order: "a0", title: "Office", status: "open", action: "", sound: "" } },
    { op: "create", kind: "beat", id: randomUUID(), projectId: film, data: { sceneId: scene, order: "a0", line: "The printer took the day off.", action: "", advance: { type: "frames", frames: 24 * 18 }, gapFrames: 0, alternates: [], voiceAssetId } },
  ] });
  return film;
}

/** A room with loudspeakers: whatever the page plays comes back into the pretend microphone, later and quieter. */
async function inRoom(context: BrowserContext, back: number): Promise<void> {
  await context.addInitScript((share) => {
    const played: MediaStream[] = [];
    const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode) => AudioNode;
    AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode, ...rest: []) {
      // The desk of a film, and nothing the microphone itself is made of.
      if (to === this.context.destination && this instanceof GainNode) {
        const copy = (this.context as AudioContext).createMediaStreamDestination();
        connect.call(this, copy);
        played.push(copy.stream);
      }
      return connect.call(this, to, ...rest);
    } as typeof AudioNode.prototype.connect;
    const { mediaDevices } = navigator;
    const ask = mediaDevices.getUserMedia.bind(mediaDevices);
    mediaDevices.getUserMedia = async (wants) => {
      const stream = await ask(wants);
      const room = new AudioContext();
      const all = room.createMediaStreamDestination();
      connect.call(room.createMediaStreamSource(stream), all);
      const air = new DelayNode(room, { delayTime: 0.08 });
      const quieter = new GainNode(room, { gain: share });
      connect.call(air, quieter);
      connect.call(quieter, all);
      for (const each of played) connect.call(room.createMediaStreamSource(each), air);
      return all.stream;
    };
  }, back);
}

const line = (page: Page) => page.getByRole("textbox", { name: "What should change in Office" });
const button = (page: Page) => page.locator(".card-tune .talk-button");

async function openFilm(context: BrowserContext, page: Page, back: number): Promise<void> {
  await pretend(context);
  await inRoom(context, back);
  await page.goto(`${URL_()}/p/${await newFilm()}/rough-cut`);
  await expect(page.locator(".alm-strip canvas")).toBeVisible();
  await line(page).click();
  // On to stay, and then the film.
  await button(page).click();
  await page.waitForFunction(() => window.isOpen());
}
const play = async (page: Page) => {
  await page.getByRole("button", { name: /^Play/ }).first().click();
  await expect(button(page)).toHaveAttribute("data-over", "");
};

test("ALM never writes down its own voice, and one press cuts in", async ({ context, page, browserName }) => {
  await openFilm(context, page, 0.4);
  await play(page);
  await page.screenshot({ path: join(import.meta.dirname, `../../../../../.run/memo/over-${browserName}.png`) });
  await page.waitForTimeout(5000);
  await expect(button(page)).toHaveAttribute("data-over", "");
  // He doesn't wait either.
  await page.keyboard.press("Alt");
  await page.evaluate(() => window.speak(1));
  await expect(button(page)).not.toHaveAttribute("data-over");
  await expect(button(page)).toHaveAttribute("data-phase", "listening");
  await expect(line(page)).toHaveValue(/talking to his fridge\.?$/);
  // His words, and not one of ALM's.
  expect(await line(page).inputValue()).toMatch(/^A man is talking to his fridge\.?$/);
});

// What the browser leaves of an echo.
test("once ALM knows the room, he talks over it, and it stops", async ({ context, page }) => {
  await openFilm(context, page, 0.05);
  await play(page);
  await page.waitForTimeout(13_000);
  await expect(button(page)).toHaveAttribute("data-over", "");
  await page.evaluate(() => window.speak(1));
  await expect(button(page)).not.toHaveAttribute("data-over");
  await expect(page.getByRole("button", { name: /^Play/ }).first()).toBeVisible();
  await expect(line(page)).toHaveValue(/talking to his fridge\.?$/);
  expect(await line(page).inputValue()).not.toMatch(/printer|coffee|lamp|telephone/i);
});
