import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { type BrowserContext, expect, type Page, test } from "../src/test/browser";
import { type DataOf, newId, parseEntities } from "../src/protocol";
import { base } from "./studio";

/*
 * The studio goes to another release while a page is open. The release is a second build of this app, which
 * says that it is one. The page from before doesn't know which scene a sound was made for, as after a
 * release that added the field. Everything it knows about the studio's release comes from here.
 */

const root = fileURLToPath(new URL("..", import.meta.url));
let folder: string;

test.beforeAll(async ({}, { workerIndex }) => {
  folder = join(root, `../../.run/e2e-next-${workerIndex}`);
  const isNext = { name: "is-next", transform: (code: string, id: string) => (id.endsWith("/src/main.tsx") ? `${code}\n;globalThis.isNextRelease = true;` : undefined) };
  await build({ root, logLevel: "error", plugins: [isNext], build: { outDir: folder, emptyOutDir: true, target: "es2023" } });
});
test.afterAll(() => rm(folder, { recursive: true, force: true }));

async function post(path: string, body: unknown): Promise<unknown> {
  const response = await fetch(base() + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

/** Forty seconds of silence. No two are the same file. */
async function song(name: string): Promise<string> {
  const RATE = 8000;
  const bytes = Buffer.alloc(44 + 2 * 40 * RATE);
  bytes.write("RIFF", 0), bytes.writeUInt32LE(bytes.length - 8, 4), bytes.write("WAVEfmt ", 8);
  bytes.writeUInt32LE(16, 16), bytes.writeUInt16LE(1, 20), bytes.writeUInt16LE(1, 22), bytes.writeUInt32LE(RATE, 24), bytes.writeUInt32LE(2 * RATE, 28), bytes.writeUInt16LE(2, 32), bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36), bytes.writeUInt32LE(bytes.length - 44, 40), bytes.write(name, 44);
  const start = (await post("/api/uploads", { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, name: `${name}.wav`, mime: "audio/wav", workspace: "studio", rights: "cleared" })) as { uploadId: string };
  const done = await fetch(`${base()}/api/uploads/${start.uploadId}`, { method: "PATCH", headers: { "X-ALM": "1", "Upload-Offset": "0" }, body: bytes });
  return ((await done.json()) as { assetId: string }).assetId;
}

type Film = { id: string; cut: string; beat: string };

async function film(): Promise<Film> {
  const made = { id: randomUUID(), cut: newId(), beat: newId() };
  const scene = newId();
  const music = await song(made.id.slice(0, 8));
  const create = (kind: string, id: string, projectId: string | null, data: object) => ({ op: "create", kind, id, projectId, data });
  const sound = { assetId: music, at: 0, in: 0, frames: 900, gainDb: 0, fadeIn: 0, fadeOut: 0, sceneId: scene };
  await post("/api/changes", { id: randomUUID(), label: "Seed", ops: [create("project", made.id, null, { type: "commercial", title: "Al Dente", stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false })] });
  await post("/api/changes", {
    id: randomUUID(),
    label: "Seed",
    ops: [
      create("scene", scene, made.id, { order: "a0", title: "Kitchen", status: "open", action: "Steam.", sound: "" }),
      create("beat", made.beat, made.id, { sceneId: scene, order: "a0", line: "Is it ready?", action: "", advance: { type: "frames", frames: 900 }, gapFrames: 0, alternates: [] }),
      create("cut", made.cut, made.id, {
        name: "Cut 01", number: 1, status: "draft", basis: {}, format: { width: 1920, height: 1080, fps: 24 },
        // Long enough to play for minutes.
        sections: [{ id: "a", type: "card", frames: 24 * 400, template: "title", text: { title: "Al Dente" }, sceneId: scene }],
        mix: { tracks: [{ id: "music", role: "music", name: "Music", clips: [sound], gainDb: 0, muted: false, solo: false }], scores: [], duckDb: -12, targetLufs: -16 },
      }),
    ],
  });
  return made;
}

async function inStudio({ id, cut, beat }: Film): Promise<{ mix: DataOf<"cut">["mix"]; line: string }> {
  const response = await fetch(`${base()}/api/sync?scope=project&project=${id}`);
  const all = parseEntities(((await response.json()) as { entities: unknown[] }).entities);
  const [found, words] = [all.find((each) => each.id === cut), all.find((each) => each.id === beat)];
  if (found?.kind !== "cut" || words?.kind !== "beat") throw new Error("The film is gone.");
  return { mix: found.data.mix, line: words.data.line };
}

/** The studio as pages see it. */
class Releases {
  private isNext = false;
  constructor(private readonly context: BrowserContext) {}

  async start(): Promise<void> {
    await this.context.route((url) => url.origin === new URL(base()).origin, async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === "/api/health") return route.fulfill({ json: { ok: true, revision: this.isNext ? "two" : "one" } });
      if (pathname === "/api/sync" && !this.isNext) {
        const response = await route.fetch();
        const text = (await response.text()).replace(/("fadeOut":\d+),"sceneId":"[^"]+"/g, "$1");
        return route.fulfill({ response, body: text });
      }
      if (/^\/(api|media)\//.test(pathname) || !this.isNext) return route.continue();
      const file = join(folder, pathname);
      return route.fulfill({ path: pathname !== "/" && existsSync(file) ? file : join(folder, "index.html") });
    });
  }

  /** The studio restarts, and the line breaks for a moment. */
  async next(): Promise<void> {
    await this.context.setOffline(true);
    this.isNext = true;
    await this.context.setOffline(false);
  }
}

const isNext = (page: Page) => page.evaluate(() => "isNextRelease" in globalThis);
const level = (page: Page) => page.getByRole("slider", { name: "Music level" });

async function open(page: Page, address: string): Promise<Releases> {
  const releases = new Releases(page.context());
  await releases.start();
  await page.clock.install();
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(base() + address);
  return releases;
}

for (const theme of ["studio-dark", "studio-parchment"]) {
  test(`what he does on the page from before waits, and "Open it" sends it whole (${theme})`, async ({ page, browserName }) => {
    const made = await film();
    await page.addInitScript((id) => localStorage.setItem("alm.theme", id), theme);
    const releases = await open(page, `/p/${made.id}/edit?cut=${made.cut}`);
    await page.getByText("Sound", { exact: true }).click();
    await expect(level(page)).toBeVisible();
    await releases.next();
    await level(page).focus();
    for (let press = 0; press < 3; press++) await page.keyboard.press("ArrowLeft");
    const wanted = await level(page).inputValue();
    const line = page.locator(".status-line");
    await expect(line).toContainText("ALM has a new version.", { timeout: 12_000 });
    // Once it has come up.
    await page.waitForTimeout(700);
    if (process.env.ALM_E2E_PICTURES) await page.screenshot({ path: join(process.env.ALM_E2E_PICTURES, `open-it-${theme}-${browserName}.png`) });
    // Nothing of it has gone out yet.
    expect((await inStudio(made)).mix.tracks[0]?.gainDb).toBe(0);
    await line.getByRole("button", { name: "Open it" }).click();
    await expect.poll(() => isNext(page).catch(() => false)).toBe(true);
    await expect.poll(async () => (await inStudio(made)).mix.tracks[0]?.gainDb).toBe(Number(wanted));
    expect((await inStudio(made)).mix.tracks[0]?.clips[0]?.sceneId).toBeTruthy();
    // He is where he was, on the sound.
    await expect(level(page)).toHaveValue(wanted);
    await expect(line).toHaveText("");
  });
}

const room = (page: Page, name: string) => page.getByRole("navigation", { name: "Rooms" }).getByRole("link", { name });

test("the next room he goes to is the new page, with every word, and nothing opens before that", async ({ page }) => {
  const made = await film();
  const releases = await open(page, `/p/${made.id}/script`);
  const line = page.locator(`[data-beat="${made.beat}"] .field-line textarea`);
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Not yet.");
  await releases.next();
  await page.keyboard.type(" Soon.");
  // A line of the script has nothing in it to lose, so it goes out as always.
  await expect.poll(async () => (await inStudio(made)).line).toBe("Is it ready? Not yet. Soon.");
  // Left open overnight, it is still there in the morning.
  await page.clock.fastForward("10:00:00");
  await page.keyboard.type(" Now!");
  expect(await isNext(page)).toBe(false);
  await room(page, "Rough Cut").click();
  await expect.poll(() => isNext(page).catch(() => false)).toBe(true);
  await expect(page).toHaveURL(new RegExp(`/p/${made.id}/rough-cut`));
  await expect(line).toHaveValue("Is it ready? Not yet. Soon. Now!");
  await expect.poll(async () => (await inStudio(made)).line).toBe("Is it ready? Not yet. Soon. Now!");
  // The new page goes from room to room as always.
  await page.evaluate(() => Object.assign(globalThis, { isSame: true }));
  await room(page, "Script").click();
  await expect(line).toHaveValue("Is it ready? Not yet. Soon. Now!");
  expect(await page.evaluate(() => "isSame" in globalThis)).toBe(true);
});

test("a film that plays goes on when he goes to another room, and the move after that is the new page", async ({ page }) => {
  const made = await film();
  const releases = await open(page, `/p/${made.id}/edit?cut=${made.cut}`);
  await expect(page.getByText("Sound", { exact: true })).toBeVisible();
  await releases.next();
  // The page knows of it once the line is back.
  await page.waitForTimeout(1500);
  await page.keyboard.press("Space");
  const pause = page.getByRole("button", { name: "Pause" }).first();
  await expect(pause).toBeVisible();
  await room(page, "Publish").click();
  await expect(page).toHaveURL(/\/publish/);
  await expect(pause).toBeVisible();
  expect(await isNext(page)).toBe(false);
  await page.keyboard.press("Space");
  await expect(pause).toHaveCount(0);
  await room(page, "Edit").click();
  await expect.poll(() => isNext(page).catch(() => false)).toBe(true);
  await expect(page).toHaveURL(/\/edit/);
});
