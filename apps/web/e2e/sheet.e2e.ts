// A character's sheet: sorting a pile into it, on a computer, on a phone, without a line and on two devices.
import { createHash, randomUUID } from "node:crypto";
import { type DataOf, type Entity, parseEntities } from "../src/protocol";
import { expect, type Page, test } from "../src/test/browser";
import { base } from "./studio";

// Playwright's WebKit sometimes stalls while opening a page. A second try is reported as flaky.
test.describe.configure({ retries: 1 });

type Character = DataOf<"character">;

async function send(path: string, body: unknown, method = "POST", headers = {}): Promise<unknown> {
  const isBytes = body instanceof Uint8Array;
  const init = { method, headers: { "X-ALM": "1", ...(!isBytes && { "Content-Type": "application/json" }), ...headers }, body: isBytes ? new Uint8Array(body) : JSON.stringify(body) };
  const response = await fetch(base() + path, init);
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

const change = (op: object) => send("/api/changes", { id: randomUUID(), label: "Seed", ops: [op] });

/** A picture nobody drew, with the shape and the name of one of somebody. */
async function addPicture(name: string, width: number, height: number, projectId?: string): Promise<string> {
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><!--${randomUUID()}--><rect width="100%" height="100%" fill="#ddd"/><ellipse cx="50%" cy="40%" rx="20%" ry="25%" fill="#b97"/></svg>`;
  const bytes = new TextEncoder().encode(drawing);
  const about = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, name, mime: "image/svg+xml", workspace: "studio", ...(projectId && { projectId }) };
  const { uploadId } = (await send("/api/uploads", about)) as { uploadId: string };
  const { assetId } = (await send(`/api/uploads/${uploadId}`, bytes, "PATCH", { "Upload-Offset": "0" })) as { assetId: string };
  await change({ op: "patch", id: assetId, baseRev: 1, patch: { width, height } });
  return assetId;
}

const PILE = ["Tuck front", "Tuck three quarter", "Tuck side", "Tuck back", "Tuck laughing", "Tuck angry", "Tuck scared"];

/** Somebody from before there were sheets, with a pile of pictures. */
async function cast(names: readonly string[] = PILE, extra: Partial<Character> = {}): Promise<string> {
  const id = randomUUID();
  const referenceAssetIds: string[] = [];
  for (const name of names) referenceAssetIds.push(await addPicture(`${name}.svg`, 600, name.includes("quarter") ? 600 : 1200));
  const data: Character = { name: "Tuck", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds, likeness: "fictional", ...extra };
  await change({ op: "create", kind: "character", id, projectId: null, data });
  return id;
}

async function read(id: string | undefined): Promise<Entity | undefined> {
  const response = await fetch(`${base()}/api/sync?scope=studio`);
  const { entities } = (await response.json()) as { entities: unknown[] };
  return parseEntities(entities).find((each) => each.id === id);
}

const onServer = async (id: string): Promise<Character> => (await read(id))?.data as Character;

const places = ({ sheet = [] }: Character) => sheet.filter(({ assetId }) => assetId).map(({ place, feeling }) => feeling ?? place);

async function open(page: Page, id: string): Promise<void> {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/cast/${id}`);
  await expect(page.getByRole("region", { name: "Pictures to place" })).toBeVisible();
}

test("seven pictures find their places with one key, also without a line to the studio", async ({ page, context }) => {
  const id = await cast();
  await open(page, id);
  await expect(page.getByText("7 pictures to place")).toBeVisible();
  await context.setOffline(true);
  await page.getByRole("region", { name: "Pictures to place" }).getByRole("button", { name: /^Place Tuck front/ }).focus();
  // Return picks it up and goes to the place it guesses. Return again puts it there and comes back.
  for (let left = PILE.length; left > 0; left -= 1) {
    await page.keyboard.press("Enter");
    await expect(page.getByText("Now choose where it goes")).toBeVisible();
    await page.keyboard.press("Enter");
    if (left > 1) await expect(page.getByText(left === 2 ? "One picture to place" : `${left - 1} pictures to place`)).toBeVisible();
  }
  await expect(page.getByRole("region", { name: "Pictures to place" })).toHaveCount(0);
  expect((await onServer(id)).sheet).toBeUndefined();
  await context.setOffline(false);
  await expect.poll(async () => places(await onServer(id))).toEqual(["front", "threeQuarter", "side", "back", "happy", "angry", "afraid"]);
});

test("two devices fill different places, and both keep theirs", async ({ page, context }) => {
  const id = await cast();
  await open(page, id);
  await context.setOffline(true);
  await page.getByRole("button", { name: /^Place Tuck side/ }).click();
  await page.getByRole("button", { name: "Put it in Side" }).click();
  const { referenceAssetIds } = await onServer(id);
  await change({ op: "patch", id, baseRev: 1, patch: { sheet: [{ id: randomUUID(), place: "back", assetId: referenceAssetIds[3], candidateIds: [] }] } });
  await context.setOffline(false);
  await expect.poll(async () => places(await onServer(id)).toSorted()).toEqual(["back", "side"]);
  await expect(page.getByRole("button", { name: "Look at Back" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Look at Side" })).toBeVisible();
});

test("a picture that was marked as a photo on another device is not approved here, and he reads why", async ({ page, context }) => {
  const id = await cast();
  const { referenceAssetIds } = await onServer(id);
  await open(page, id);
  await context.setOffline(true);
  await page.getByRole("button", { name: /^Place Tuck side/ }).click();
  await page.getByRole("button", { name: "Put it in Side" }).click();
  await change({ op: "patch", id: referenceAssetIds[2], baseRev: 2, patch: { photoOfPerson: true } });
  await context.setOffline(false);
  await expect(page.getByText(/That is a photo of a real person, so it stays a reference photo/)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Place Tuck side/ })).toBeVisible();
  expect((await onServer(id)).sheet ?? []).toEqual([]);
});

test("a film's own picture comes over as a copy that says where it is from", async ({ page }) => {
  const film = randomUUID();
  await change({ op: "create", kind: "project", id: film, projectId: null, data: { type: "commercial", title: `Film ${film}`, stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } });
  const name = `Back in the film ${film.slice(0, 8)}`;
  const theirs = await addPicture(`${name}.svg`, 600, 1200, film);
  const id = await cast(["Tuck side"], { sheet: [{ id: "f", place: "front", assetId: await addPicture("Tuck.svg", 600, 1200), candidateIds: [] }] });
  await open(page, id);
  await page.getByRole("button", { name: "Add Back" }).click();
  await page.getByRole("textbox", { name: "Choose a picture. Search" }).fill(name);
  await page.getByRole("button", { name }).click();
  await expect(page.getByRole("button", { name: "Look at Back" })).toBeVisible();
  await expect.poll(async () => places(await onServer(id))).toEqual(["front", "back"]);
  const copy = await read((await onServer(id)).sheet?.[1]?.assetId);
  expect(copy?.id).not.toBe(theirs);
  expect(copy?.projectId).toBeNull();
  expect((copy?.data as DataOf<"asset">).madeFrom).toEqual([theirs]);
});

test("on a phone nothing lies over the place he is going for", async ({ browser, browserName }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ...(browserName === "chromium" && { isMobile: true }) });
  const page = await context.newPage();
  const id = await cast();
  await open(page, id);
  for (const name of PILE) {
    await page.getByRole("button", { name: new RegExp(`^Place ${name}`) }).tap();
    const place = page.locator("[data-guess] > button");
    // It is the thing under his thumb, and not the tray, the rail or anything else.
    await expect
      .poll(() =>
        place.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const corners = [0.05, 0.5, 0.95].flatMap((x) => [0.05, 0.5, 0.95].map((y) => [box.left + box.width * x, box.top + box.height * y] as const));
          return corners.every(([x, y]) => element.contains(document.elementFromPoint(x, y)));
        }),
      )
      .toBe(true);
    await place.tap();
  }
  await expect.poll(async () => places(await onServer(id)).length).toBe(7);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await context.close();
});

test("a color comes from the picture, and a crash keeps half a word", async ({ page, context }) => {
  const front = await addPicture("Tuck.svg", 600, 1200);
  const outfit = { id: "robe", name: "Bathrobe", words: "" };
  const id = await cast(["Tuck side"], { sheet: [{ id: "f", place: "front", assetId: front, candidateIds: [] }], outfits: [outfit] });
  await open(page, id);
  await page.getByRole("button", { name: "Pick them from the front view" }).click();
  const finder = page.getByRole("button", { name: /^Pick Skin/ });
  await finder.click();
  // The middle of the picture is in the face that was drawn there.
  await expect.poll(async () => (await onServer(id)).colors).toEqual([{ name: "Skin", hex: "#bb9977" }]);
  await page.keyboard.press("Escape");

  await page.getByRole("textbox", { name: "What Bathrobe is" }).click();
  await page.keyboard.type("Blue, with a belt that isn’t hi");
  const again = await context.newPage();
  await page.close();
  await open(again, id);
  await expect(again.getByRole("textbox", { name: "What Bathrobe is" })).toHaveValue("Blue, with a belt that isn’t hi");
  await expect.poll(async () => (await onServer(id)).outfits?.[0]?.words).toBe("Blue, with a belt that isn’t hi");
});

test("a hundred pictures open at once", async ({ page }) => {
  test.setTimeout(90_000);
  const names = Array.from({ length: 100 }, (_, index) => `Tuck ${index}`);
  const id = await cast(names);
  const { referenceAssetIds } = await onServer(id);
  const place = (assetId: string, index: number) => ({ id: `p${index}`, place: index < 60 ? "pose" : "face", label: `Number ${index}`, assetId, candidateIds: [] });
  await change({ op: "patch", id, baseRev: 1, patch: { sheet: referenceAssetIds.slice(1).map(place) } });
  await open(page, id);
  await page.getByRole("link", { name: "Cast", exact: true }).first().click();
  const card = page.locator(`a.portrait[href="/cast/${id}"]`);
  await expect(card).toBeVisible();
  const took = await card.evaluate(async (element: HTMLElement) => {
    const start = performance.now();
    element.click();
    while (document.querySelectorAll(".sheet-place img").length < 100) await new Promise(requestAnimationFrame);
    // Once more, so it is on the screen and not only in the page.
    await new Promise(requestAnimationFrame);
    return performance.now() - start;
  });
  test.info().annotations.push({ type: "took", description: `${Math.round(took)} ms` });
  console.log(`a hundred pictures: ${Math.round(took)} ms`);
  expect(took).toBeLessThan(300);
});

test("a name gets smaller before a word of it breaks, while he types it too, and is large again when it fits", async ({ page }) => {
  const id = await cast([], { name: "Billy The Cameraman" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/cast/${id}`);
  const title = page.locator("h1 .whole-words");
  /** How many lines it takes, and how large it is beside the full size. */
  const look = () => title.evaluate((one) => {
    const full = Number.parseFloat(getComputedStyle(one.parentElement ?? one).fontSize);
    const { fontSize, lineHeight } = getComputedStyle(one);
    return [Math.round(one.getBoundingClientRect().height / Number.parseFloat(lineHeight)), Number.parseFloat(fontSize) / full < 0.99] as const;
  });
  await expect.poll(look).toEqual([2, true]);
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("Billy The Cinematographer");
  await expect.poll(look).toEqual([2, true]);
  await name.fill("Billy");
  await expect.poll(look).toEqual([1, false]);
});
