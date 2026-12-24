import { createHash, randomUUID } from "node:crypto";
import { crc32 } from "node:zlib";
import { expect, type Page, test } from "../src/test/browser";
import { type Entity, parseEntities } from "../src/protocol";
import { base } from "./studio";

/*
 * Films under what they are for, against the real studio and its rules. Other tests use the same studio, so
 * every name here is this test's own.
 */

type Step = Record<string, unknown>;

/** Two by two pixels of red. */
const RED = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==", "base64");

async function write(label: string, ops: Step[]): Promise<void> {
  const response = await fetch(`${base()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ id: randomUUID(), label, ops }) });
  if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
}

async function all(): Promise<Entity[]> {
  const response = await fetch(`${base()}/api/sync?scope=studio`);
  return parseEntities(((await response.json()) as { entities: unknown[] }).entities);
}
const read = async (id: string): Promise<Entity | undefined> => (await all()).find((entity) => entity.id === id);

const dataOf = async (id: string) => (await read(id))?.data as Record<string, unknown> | undefined;

/** Two studio products and one private one, with films in them. */
class Shop {
  readonly name = randomUUID().slice(0, 6);
  readonly products = { first: randomUUID(), second: randomUUID(), private: randomUUID() };
  readonly films = { one: randomUUID(), two: randomUUID(), done: randomUUID(), hard: randomUUID() };

  static async open(): Promise<Shop> {
    const shop = new Shop();
    const { products, films, name } = shop;
    const kit = (id: string, title: string, more: object = {}): Step => ({ op: "create", kind: "brand", id, projectId: null, data: { name: `${title} ${name}`, version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more } });
    const film = (id: string, title: string, brandId: string, workspace = "studio"): Step => ({ op: "create", kind: "project", id, projectId: null, data: { type: "commercial", title: `${title} ${name}`, stage: "cut", workspace, fps: 24, aspect: "16:9", archived: false, brandId } });
    await write("Seed products", [kit(products.first, "Radio"), kit(products.second, "Kettle"), kit(products.private, "Hard hat", { workspace: "private" })]);
    await write("Seed films", [film(films.one, "One", products.first), film(films.two, "Two", products.first), film(films.done, "Done", products.first), film(films.hard, "Hard", products.private, "private")]);
    const format = { width: 1920, height: 1080, fps: 24 };
    const cut = randomUUID();
    await write("Seed a cut", [{ op: "create", kind: "cut", id: cut, projectId: films.done, data: { name: "Cut 01", number: 1, status: "draft", basis: {}, format, sections: [{ id: "a", type: "card", frames: 48, template: "title", text: { title: "Over" } }], mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -16 } } }]);
    await write("Approve", [{ op: "patch", id: cut, baseRev: 1, patch: { status: "approved" } }]);
    return shop;
  }

  async show(page: Page, path = `/products/${this.products.first}`): Promise<void> {
    await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
    await page.goto(base() + path);
  }

  film = (page: Page, id: string) => page.locator(`[data-film="${id}"]`);
}

/** The product whose page is open. The app can hold an address back for a moment. */
async function productOn(page: Page): Promise<string> {
  await expect(page).toHaveURL(/\/products\/(?!new$)[^/]+$/);
  return new URL(page.url()).pathname.split("/").at(-1) ?? "";
}

const undo = (page: Page) => page.keyboard.press("ControlOrMeta+z");

test("a film moves to another product from its menu, and undo puts it back", async ({ page }) => {
  const shop = await Shop.open();
  await shop.show(page);
  const film = shop.film(page, shop.films.one);
  await film.hover();
  await film.getByRole("button", { name: /^More for/ }).click();
  await expect(page.getByRole("menuitem", { name: `Move to Hard hat ${shop.name}` })).toBeVisible();
  await page.getByRole("menuitem", { name: `Move to Kettle ${shop.name}` }).click();
  await expect(film).toHaveCount(0);
  await expect.poll(async () => (await dataOf(shop.films.one))?.brandId).toBe(shop.products.second);
  await undo(page);
  await expect(film).toBeVisible();
  await expect.poll(async () => (await dataOf(shop.films.one))?.brandId).toBe(shop.products.first);
});

test("several move at once, an approved one keeps its kit, and one undo takes all of it back", async ({ page }) => {
  const shop = await Shop.open();
  await shop.show(page);
  await expect(page.locator("[data-film]")).toHaveCount(3);
  await page.locator("[data-film] .cover-link").first().focus();
  await page.keyboard.press("x");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("x");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("x");
  await expect(page.getByRole("region", { name: "Selected projects" })).toContainText("3 projects");
  await page.getByRole("button", { name: "Move to" }).click();
  await page.getByRole("menu").getByText(`Kettle ${shop.name}`).click();
  await expect(page.getByText("Nothing made for it yet.")).toBeVisible();
  await expect.poll(() => dataOf(shop.films.done)).toMatchObject({ brandId: shop.products.first, productId: shop.products.second });
  await expect.poll(() => dataOf(shop.films.two)).toMatchObject({ brandId: shop.products.second });
  await undo(page);
  await expect(page.locator("[data-film]")).toHaveCount(3);
  await expect.poll(async () => (await dataOf(shop.films.done))?.productId).toBeUndefined();
  await expect.poll(async () => (await dataOf(shop.films.two))?.brandId).toBe(shop.products.first);
});

test("an approved film keeps its kit, though its cuts are not on this device yet", async ({ page }) => {
  const shop = await Shop.open();
  // Its film is here before what is in it.
  await page.route(`**/api/sync?*project=${shop.films.done}*`, () => undefined);
  await shop.show(page);
  const film = shop.film(page, shop.films.done);
  await film.hover();
  await film.getByRole("button", { name: /^More for/ }).click();
  await page.getByRole("menuitem", { name: `Move to Kettle ${shop.name}` }).click();
  await expect.poll(() => dataOf(shop.films.done)).toMatchObject({ brandId: shop.products.first, productId: shop.products.second });
});

test("a new product needs a name, and an idea started in it is its own", async ({ page }) => {
  const shop = await Shop.open();
  await shop.show(page, "/projects");
  await page.getByRole("button", { name: "New workspace" }).click();
  const name = `Safety week ${shop.name}`;
  await page.getByRole("textbox", { name: "Workspace name" }).pressSequentially(name);
  await page.getByRole("button", { name: /^Start it/ }).click();
  await expect(page.getByText("Nothing made for it yet.")).toBeVisible();
  const productId = await productOn(page);
  await expect.poll(() => dataOf(productId)).toMatchObject({ name });
  await page.getByRole("button", { name: "New idea" }).click();
  const title = `Mind the ladder ${shop.name}`;
  await page.getByRole("textbox", { name: "A new idea" }).pressSequentially(title);
  await expect(page.getByRole("button", { name: `What it is for: for ${name}` })).toBeVisible();
  await page.keyboard.press("Enter");
  await page.goto(`${base()}/products/${productId}`);
  const film = page.locator("[data-film]", { hasText: title });
  await expect(film).toBeVisible();
  const id = (await film.getAttribute("data-film")) ?? "";
  await expect.poll(() => dataOf(id)).toMatchObject({ brandId: productId });
});

test("half an idea is still for what he chose after a reload", async ({ page }) => {
  const shop = await Shop.open();
  await shop.show(page, "/");
  const title = `Mind the gap ${shop.name}`;
  await page.getByRole("textbox", { name: "A new idea" }).pressSequentially(title);
  await page.getByRole("button", { name: /^What it is for/ }).click();
  await page.getByRole("menuitemradio", { name: new RegExp(`^Hard hat ${shop.name}`) }).click();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "A new idea" })).toHaveValue(title);
  await expect(page.getByRole("button", { name: `What it is for: for Hard hat ${shop.name}` })).toBeVisible();
  await page.getByRole("textbox", { name: "A new idea" }).press("Enter");
  const made = async () => (await all()).find((entity) => entity.kind === "project" && entity.data.title === title);
  await expect.poll(made).toMatchObject({ data: { brandId: shop.products.private } });
});

test("a picture he chooses is the product's logo wherever it is shown, and undo takes it away", async ({ page }) => {
  const shop = await Shop.open();
  await shop.show(page, "/products/new");
  const name = `Lamp ${shop.name}`;
  await page.getByRole("textbox", { name: "Workspace name" }).pressSequentially(name);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "or choose a picture" }).click();
  await (await chooser).setFiles({ name: "lamp.png", mimeType: "image/png", buffer: pictureOf(name) });
  await expect(page.locator(".product-top .product-mark img")).toBeVisible();
  await page.getByRole("button", { name: /^Start it/ }).click();
  await expect(page.getByRole("button", { name: `Change the logo of ${name}` })).toBeVisible();
  const productId = await productOn(page);
  await expect.poll(async () => (await dataOf(productId))?.iconAssetId).toBeTruthy();
  const icon = String((await dataOf(productId))?.iconAssetId);
  expect(await dataOf(icon)).toMatchObject({ rights: "unknown", rightsNote: "An app icon, to find this product by. Not for films." });
  await expect(page.locator(".icon-card img")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.keyboard.type(name);
  await expect(page.getByRole("option", { name }).locator("img")).toBeVisible();
  await page.keyboard.press("Escape");
  await undo(page);
  await expect(page.locator(".icon-card img")).toHaveCount(0);
});

/** No two are the same, because equal files are stored once, and then a file he has stays as it was. */
function pictureOf(name: string): Buffer<ArrayBuffer> {
  const text = Buffer.from(`tEXtName\0${name}`, "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(text.length - 4);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(text));
  return Buffer.concat([RED.subarray(0, 33), length, text, sum, RED.subarray(33)]);
}

/** A picture that belongs to a film, as if he had added it there. */
async function addToFilm(projectId: string, workspace: string, name: string): Promise<string> {
  const bytes = pictureOf(name);
  const headers = { "X-ALM": "1" };
  const request = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, name, mime: "image/png", workspace, projectId, rights: "cleared" };
  const start = (await (await fetch(`${base()}/api/uploads`, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(request) })).json()) as { uploadId: string };
  const done = await fetch(`${base()}/api/uploads/${start.uploadId}`, { method: "PATCH", headers: { ...headers, "Upload-Offset": "0" }, body: new Uint8Array(bytes) });
  return ((await done.json()) as { assetId: string }).assetId;
}

test("a film's picture can be its product's logo, as a copy, in any workspace", async ({ page }) => {
  const shop = await Shop.open();
  for (const [product, film, workspace] of [[shop.products.private, shop.films.hard, "private"], [shop.products.first, shop.films.one, "studio"]] as const) {
    const name = `Sign ${workspace} ${shop.name}.png`;
    const inFilm = await addToFilm(film, workspace, name);
    await shop.show(page, `/products/${product}`);
    await page.getByRole("button", { name: "a logo for films" }).click();
    await page.getByRole("button", { name: "Add a logo" }).click();
    await page.getByRole("textbox", { name: "Add a logo. Search" }).fill(name);
    await page.getByTitle(name).click();
    // A film uses the kit, so its new logo is in the next version.
    await expect(page.getByRole("button", { name: /^Version 2/ })).toBeVisible();
    const next = async () => (await all()).find(({ kind, data }) => kind === "brand" && "productId" in data && data.productId === product);
    await expect.poll(async () => Boolean(await next())).toBe(true);
    const [logo = ""] = ((await next())?.data as { logoAssetIds?: string[] }).logoAssetIds ?? [];
    expect(logo).not.toBe(inFilm);
    const copy = await read(logo);
    expect(copy).toMatchObject({ projectId: null, data: { rights: "cleared", madeFrom: [inFilm] } });
  }
});

test("the sentence narrows the page, and the device remembers it", async ({ page }) => {
  const shop = await Shop.open();
  await shop.show(page, "/projects");
  await page.getByRole("button", { name: /^Workspace:/ }).click();
  // The counts stand in a column of their own.
  const edges = await page.locator(".menu-detail:visible").evaluateAll((all) => all.map((each) => Math.round(each.getBoundingClientRect().right)));
  expect(new Set(edges).size).toBe(1);
  await page.getByRole("menuitemradio", { name: `Radio ${shop.name}` }).click();
  await expect(page.locator(".shelf")).toHaveCount(1);
  await expect(page.locator("[data-film]")).toHaveCount(3);
  await page.reload();
  await expect(page.getByRole("button", { name: `Workspace: for Radio ${shop.name}` })).toBeVisible();
  await expect(page.locator("[data-film]")).toHaveCount(3);
  await page.getByRole("link", { name: `Radio ${shop.name}` }).click();
  await expect(page).toHaveURL(new RegExp(`/products/${shop.products.first}$`));
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Projects", exact: true })).toBeVisible();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("everything is under a thumb, and nothing scrolls sideways", async ({ page }) => {
    const shop = await Shop.open();
    await shop.show(page);
    // One row is two of them here.
    await page.getByRole("button", { name: "All of them" }).tap();
    const film = shop.film(page, shop.films.one);
    await film.getByRole("button", { name: /^More for/ }).tap();
    await page.getByRole("menuitem", { name: "Select" }).tap();
    // While he picks, the whole picture picks.
    await shop.film(page, shop.films.two).locator(".cover-link").tap();
    await expect(page.getByRole("region", { name: "Selected projects" })).toContainText("2 projects");
    expect(new URL(page.url()).pathname).toBe(`/products/${shop.products.first}`);
    const small = await page.locator(".films-bar button, .product-page .ask-word, .shelf .icon-button, .product-back").evaluateAll((all) =>
      all.flatMap((each) => {
        const { width, height } = each.getBoundingClientRect();
        const more = getComputedStyle(each, "::before").content === "none" ? 0 : 16;
        return width > 0 && height + more < 40 ? [`${each.className} ${Math.round(height)}`] : [];
      }),
    );
    expect(small).toEqual([]);
    await page.getByRole("button", { name: "Move to" }).tap();
    await page.getByRole("menu").getByText(`Kettle ${shop.name}`).tap();
    await expect(page.locator("[data-film]")).toHaveCount(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    await page.goto(`${base()}/projects`);
    await expect(page.locator(".shelf").first()).toBeVisible();
    expect(await page.locator(".projects-page").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
  });
});
