import { createHash, randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "../../test/browser";
import { type Entity, type EntityOf, type Op, parseEntities } from "../../protocol";
import { syncResponse, uploadPart, uploadStart } from "../../protocol/wire";
import { readVersion, type Version, writeVersion } from "../version";

const URL_OF_APP = process.env.ALM_E2E_URL ?? "";
const API = process.env.ALM_E2E_API ?? "";

/** Opens the app as it would be after a while of use. */
export async function open(page: Page, path = "/"): Promise<void> {
  await page.addInitScript(() => {
    sessionStorage.setItem("alm.launched", "1");
    sessionStorage.setItem("alm.open", "1");
  });
  await page.goto(URL_OF_APP + path);
}

async function read(projectId: string | null): Promise<Entity[]> {
  const response = await fetch(`${API}/api/sync?${projectId ? `scope=project&project=${projectId}` : "scope=studio"}`);
  return parseEntities(syncResponse.parse(await response.json()).entities);
}

/** What happened to the money, for every job that costs some. */
export const paidJobs = async (projectId: string): Promise<(string | undefined)[]> =>
  (await read(projectId)).flatMap((each) => (each.kind === "job" && each.data.type === "generate" ? [each.data.paid?.state] : []));

/** What the studio itself has, whatever the page shows. */
export async function versionsOf(projectId: string): Promise<{ cut: EntityOf<"cut">; version: Version }[]> {
  const cuts = (await read(projectId)).filter((each) => each.kind === "cut");
  return cuts.flatMap((cut) => {
    const version = readVersion(cut.data);
    return version ? [{ cut, version }] : [];
  });
}

async function change(label: string, ...ops: Op[]): Promise<void> {
  const response = await fetch(`${API}/api/changes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-ALM": "1" },
    body: JSON.stringify({ id: randomUUID(), label, ops }),
  });
  if (!response.ok) throw new Error(await response.text());
}

/** Something he does on another device. */
export async function elsewhere(projectId: string, edit: (version: Version) => Version): Promise<void> {
  const [made] = await versionsOf(projectId);
  if (!made) throw new Error("There is no version yet.");
  await change("From the iPad", { op: "patch", id: made.cut.id, baseRev: made.cut.rev, patch: writeVersion(edit(made.version)) });
}

/** A new picture project, with his words in it. */
export async function begin(idea: string): Promise<string> {
  const id = randomUUID();
  const data = { type: "image", title: idea.split(".")[0], idea, stage: "idea", workspace: "studio", fps: 24, aspect: "1:1", archived: false };
  await change("Begin", { op: "create", kind: "project", id, projectId: null, data });
  return id;
}

/** Drops a picture that is drawn on the spot, bright on top and dark below. No two are the same file. */
export async function dropPicture(page: Page, onto: string): Promise<void> {
  await page.evaluate(async (selector) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 800;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No canvas");
    const sky = context.createLinearGradient(0, 0, 0, 800);
    sky.addColorStop(0, "moccasin");
    sky.addColorStop(1, "midnightblue");
    context.fillStyle = sky;
    context.fillRect(0, 0, 1200, 800);
    context.fillStyle = "tomato";
    context.beginPath();
    context.arc(820, 330, 150 + Math.random() * 20, 0, 7);
    context.fill();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob ?? new Blob()], "sunset.png", { type: "image/png" }));
    const target = document.querySelector(selector);
    for (const type of ["dragenter", "dragover", "drop"]) target?.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, onto);
}

export async function drag(page: Page, from: Locator, by: { x: number; y: number }): Promise<void> {
  const box = await from.boundingBox();
  if (!box) throw new Error("There is nothing to drag.");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by.x, y + by.y, { steps: 8 });
  await page.mouse.up();
}

export const options = (page: Page) => page.locator(".start-wall button");
export const words = (page: Page, slot: string) => page.locator(`.canvas [data-slot="${slot}"]`);
export const projectIn = (page: Page): string => /\/p\/([^/?]+)/.exec(page.url())?.[1] ?? "";

/** Picks an option once the pictures and the brand are in it. */
export async function pick(page: Page, number: number): Promise<void> {
  await expect(options(page)).toHaveCount(5);
  await options(page).nth(number - 1).click();
  await expect(page.locator(".desk-frame")).toBeVisible();
}

/** Stores a file that the director cleared, and waits until the worker has made its copies. */
async function stored(name: string, mime: string, bytes: Buffer, projectId: string | null): Promise<string> {
  const headers = { "X-ALM": "1", "Content-Type": "application/json" };
  const facts = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, name, mime, ...(projectId && { projectId }), workspace: "studio", rights: "cleared", silentOnly: false };
  const { uploadId } = uploadStart.parse(await (await fetch(`${API}/api/uploads`, { method: "POST", headers, body: JSON.stringify(facts) })).json()) as { uploadId: string };
  const sent = await fetch(`${API}/api/uploads/${uploadId}`, { method: "PATCH", headers: { ...headers, "Content-Type": "application/octet-stream", "Upload-Offset": "0" }, body: new Uint8Array(bytes) });
  const { assetId = "" } = uploadPart.parse(await sent.json());
  await expect
    .poll(async () => (await read(projectId)).some((each) => each.id === assetId && each.kind === "asset" && each.data.derived.proxy !== undefined), { timeout: 60_000 })
    .toBe(true);
  return assetId;
}

/** What the studio says this file was made from. */
export const sourcesOf = async (assetId: string): Promise<readonly string[] | undefined> => (await read(null)).flatMap((each) => (each.id === assetId && each.kind === "asset" ? [each.data.madeFrom] : []))[0];

/**
 * A film of one shot. Its file is cleared, and the person in it has the given likeness (defaults to blocked). The
 * file is the film's own take, or the scene's picture out of the studio's library. Returns the file.
 */
export async function filmWithParody(title: string, name: string, file: { name: string; mime: string; bytes: Buffer }, isStudios: boolean, likeness: "blocked" | "parodyPending" = "blocked"): Promise<string> {
  const [projectId, sceneId, characterId, beatId, shotId, takeId] = Array.from({ length: 6 }, () => randomUUID()) as [string, string, string, string, string, string];
  await change("A film", { op: "create", kind: "project", id: projectId, projectId: null, data: { type: "commercial", title, stage: "production", workspace: "studio", fps: 24, aspect: "16:9", archived: false } });
  const assetId = await stored(file.name, file.mime, file.bytes, isStudios ? null : projectId);
  const create = (kind: "character" | "scene" | "beat" | "shot" | "take", id: string, data: object): Op => ({ op: "create", kind, id, projectId, data: { ...data } });
  await change(
    "What is in it",
    create("character", characterId, { name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness }),
    create("scene", sceneId, { order: "a0", title: "Kitchen", status: "open", action: "", sound: "", ...(isStudios && { frameAssetId: assetId }) }),
    create("beat", beatId, { sceneId, order: "a0", line: "", action: "Stirs", advance: { type: "frames", frames: 48 }, gapFrames: 0, alternates: [] }),
    create("shot", shotId, { sceneId, order: "a0", beatIds: [beatId], title: "", camera: "", prompt: "", characterIds: [characterId], params: {}, frames: 48 }),
  );
  if (isStudios) return assetId;
  const recipe = { provider: "upload", model: "", prompt: "", params: {}, referenceAssetIds: [] };
  await change("Its take", create("take", takeId, { shotId, number: 1, assetId, recipe, status: "ready" }));
  return assetId;
}
