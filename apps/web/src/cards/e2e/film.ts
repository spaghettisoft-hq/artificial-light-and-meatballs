import { createHash, randomBytes, randomUUID } from "node:crypto";
import { deflateSync, crc32 } from "node:zlib";
import { expect, type Page } from "../../test/browser";
import type { Entity } from "../../protocol";

export const base = (): string => process.env.ALM_E2E_URL ?? "";
/** A real one takes a minute. */
export const DRAWN_MS = 2500;

/** What the pretend crew makes of something he says. Anything else is praise. */
export const ANSWERS: readonly (readonly [said: string, reply: string])[] = [
  ["It has to be a phone", "words, picture\nact 1: His thumb presses the button in the app.\npicture: A phone, and not a radio."],
  ["Make it shorter", "words\nline 1: Shorter. Over."],
  ["that thing there", "unclear"],
  ["sounds too young", "voice\nvoice Kroft: Lewis, 0.9"],
];

async function post(path: string, body: unknown, url = base()): Promise<unknown> {
  const response = await fetch(url + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

/** A picture of one color, another each time. The same bytes twice would be one file. */
export async function picture(url = base()): Promise<string> {
  const [width, height] = [160, 90];
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(new Array<Buffer>(width).fill(randomBytes(3)))]);
  const chunk = (type: string, data: Buffer): Buffer => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2], 8);
  const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(new Array<Buffer>(height).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
  return upload(bytes, { name: "scene.png", mime: "image/png", origin: "generated" }, url);
}

/** A second of a very quiet noise, another each time. */
export async function sound(url = base()): Promise<string> {
  const [rate, data] = [8000, Buffer.alloc(8000, randomBytes(64))];
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.set([1, 0, 1, 0], 20);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate, 28);
  head.set([1, 0, 8, 0], 32);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  const id = await upload(Buffer.concat([head, data]), { name: "line.wav", mime: "audio/wav", origin: "scratch" }, url);
  await post("/api/changes", { id: randomUUID(), label: "Timed a voice", ops: [{ op: "patch", id, baseRev: 1, patch: { durationMs: 1000 } }] }, url);
  return id;
}

async function upload(bytes: Buffer, file: { name: string; mime: string; origin: string }, url: string): Promise<string> {
  const about = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, workspace: "studio", rights: "cleared", ...file };
  const { uploadId } = (await post("/api/uploads", about, url)) as { uploadId: string };
  const stored = await fetch(`${url}/api/uploads/${uploadId}`, { method: "PATCH", headers: { "X-ALM": "1", "Upload-Offset": "0" }, body: new Uint8Array(bytes) });
  return ((await stored.json()) as { assetId: string }).assetId;
}

export type Film = { project: string; scenes: string[] };

/** A film with this many drawn scenes. */
export async function newFilm(count = 6, { isDrawn = true } = {}): Promise<Film> {
  const project = randomUUID();
  const create = (kind: string, id: string, data: object, projectId: string | null = project) => ({ op: "create", kind, id, projectId, data });
  await post("/api/changes", { id: randomUUID(), label: "Seed", ops: [create("project", project, { type: "commercial", title: "Out at Second", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, null)] });
  const scenes = Array.from({ length: count }, () => randomUUID());
  const recipe = { provider: "codex", model: "image_generation", prompt: "One still frame.", params: {}, referenceAssetIds: [] };
  const made = await Promise.all(scenes.map(async (scene, index) => {
    const [beat, shot, assetId] = [randomUUID(), randomUUID(), await picture()];
    return [
      create("scene", scene, { order: `a${index}`, title: `Scene ${index + 1}`, status: "open", action: "A stage.", sound: "" }),
      create("beat", beat, { sceneId: scene, order: "a0", speaker: "Kroft", line: "Forty-one was great. Over.", action: "His thumb presses the button.", advance: { type: "auto" }, gapFrames: 0, alternates: [] }),
      create("shot", shot, { sceneId: scene, order: "a0", beatIds: [beat], title: "", camera: "Medium shot", prompt: "", characterIds: [], params: {}, frames: 96 }),
      ...(isDrawn ? [create("take", randomUUID(), { shotId: shot, number: 1, assetId, recipe, status: "ready" })] : []),
    ];
  }));
  await post("/api/changes", { id: randomUUID(), label: "Seed", ops: made.flat() });
  return { project, scenes };
}

export async function entities({ project }: Film): Promise<Entity[]> {
  return ((await (await fetch(`${base()}/api/sync?scope=project&project=${project}`)).json()) as { entities: Entity[] }).entities;
}
/** What the studio has of every scene, in the order of the film. */
export async function statuses(film: Film): Promise<string[]> {
  const all = await entities(film);
  return film.scenes.map((id) => all.flatMap((one) => (one.id === id && one.kind === "scene" ? [one.data.status] : []))[0] ?? "gone");
}

export async function openCards(page: Page, { project }: Film): Promise<void> {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${project}/rough-cut`);
  await page.getByRole("button", { name: "Go through them" }).click();
  await expect(card(page)).toBeVisible();
}
export const card = (page: Page) => page.locator(".cards-stage .scene-card");
export const small = (page: Page, number: number) => page.locator(".cards-small").nth(number - 1);
export const lit = (page: Page) => page.locator(".cards-big[data-lit]");
export const left = (page: Page) => page.locator(".cards-row [role=status]");

/** The first scene could go two other ways, and one more scene could come after it. */
export async function giveWays(film: Film): Promise<void> {
  const [scene = ""] = film.scenes;
  const pitchId = randomUUID();
  const ways = [
    { id: "gemini", by: "google", what: "The ump answers him", place: "instead", action: "Kroft leans on the podium.", camera: "Close, low", lines: [{ id: "g1", speaker: "Kroft", text: "Forty-one was great. Over." }, { id: "g2", speaker: "The ump", text: "Out." }] },
    { id: "after", by: "openai", what: "Left alone", place: "after", action: "The podium at night.", camera: "Wide", lines: [{ id: "o1", speaker: "Kroft", text: "Still here. Over." }] },
    { id: "his", by: "owner", what: "What you wrote", place: "instead", action: "An empty podium.", lines: [{ id: "h1", text: "", action: "The microphone hums." }] },
  ];
  await post("/api/changes", { id: randomUUID(), label: "Ways", ops: [{ op: "patch", id: scene, baseRev: 1, patch: { ways, way: { id: "claude", by: "anthropic", pitchId } } }] });
}

/** Kroft is new in this film, with three pictures of what he might look like, and Hollis is in the cast. */
export async function bringKroft(film: Film, count = 3): Promise<{ kroft: string; hollis: string }> {
  const { project } = film;
  const [kroft, hollis] = [randomUUID(), randomUUID()];
  const person = (name: string, rest: object) => ({ name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...rest });
  const mockups = await Promise.all(["A big nose.", "A bald head.", "A mustache."].slice(0, count).map(async (description) => ({ assetId: await picture(), description, wardrobe: "A brown suit." })));
  const create = (id: string, data: object) => ({ op: "create", kind: "character", id, projectId: null, data });
  await post("/api/changes", { id: randomUUID(), label: "People", ops: [create(kroft, person("Kroft", { stage: "mockup", role: "main", backstory: "He still argues about 1991.", speechStyle: "Mumbles.", ...(count > 0 && { mockups }) })), create(hollis, person(`Hollis ${project.slice(0, 4)}`, {}))] });
  // Other films in this studio have a Kroft as well, so his lines say who he is.
  const lines = (await entities(film)).filter(({ kind }) => kind === "beat");
  await post("/api/changes", { id: randomUUID(), label: "Cast", ops: [{ op: "patch", id: project, baseRev: 1, patch: { casting: [{ role: "Kroft", characterId: kroft }] } }, ...lines.map(({ id, rev }) => ({ op: "patch", id, baseRev: rev, patch: { characterId: kroft } }))] });
  return { kroft, hollis };
}

export async function people(): Promise<Extract<Entity, { kind: "character" }>[]> {
  const { entities: all } = (await (await fetch(`${base()}/api/sync?scope=studio`)).json()) as { entities: Entity[] };
  return all.flatMap((one) => (one.kind === "character" ? [one] : []));
}

/** One more picture of somebody, as the studio adds it. */
export async function addMockup(url: string, characterId: string, input: object): Promise<void> {
  const { entities: all } = (await (await fetch(`${url}/api/sync?scope=studio`)).json()) as { entities: Entity[] };
  const one = all.find(({ id }) => id === characterId);
  if (one?.kind !== "character") return;
  await post("/api/changes", { id: randomUUID(), label: "Mockup", ops: [{ op: "patch", id: characterId, baseRev: one.rev, patch: { mockups: [...(one.data.mockups ?? []), { assetId: await picture(url), description: "With glasses.", wardrobe: "A brown suit.", ...input }] } }] }, url);
}
