import { createHash, randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "../../test/browser";
import { type DataOf, type Entity, type EntityOf, type Kind, type Op, parseEntities } from "../../protocol";
import { syncResponse } from "../../protocol/wire";

const API = process.env.ALM_E2E_API ?? "";
const APP = process.env.ALM_E2E_URL ?? "";

/** As the director's own page calls it, with no agent's name. */
async function post(path: string, body: object, method = "POST"): Promise<Record<string, unknown>> {
  const response = await fetch(API + path, { method, headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<Record<string, unknown>>;
}

async function storePicture(png: Buffer): Promise<string> {
  const facts = { sha256: createHash("sha256").update(png).digest("hex"), bytes: png.length, name: "kitchen.png", mime: "image/png", workspace: "studio", rights: "cleared" };
  const { assetId, uploadId } = await post("/api/uploads", facts);
  if (assetId) return String(assetId);
  const headers = { "X-ALM": "1", "Upload-Offset": "0", "Content-Type": "application/octet-stream" };
  const response = await fetch(`${API}/api/uploads/${String(uploadId)}`, { method: "PATCH", headers, body: new Uint8Array(png) });
  return String(((await response.json()) as { assetId: string }).assetId);
}

/** A film with two scenes, three lines and a drawn frame, fresh for each test. */
export class Film {
  private constructor(
    readonly page: Page,
    readonly id: string,
  ) {}

  static async open(page: Page, { line = "Is that my pot?" } = {}): Promise<Film> {
    await page.setContent('<body style="margin:0;height:100vh;background:linear-gradient(steelblue,sandybrown)"><div style="position:absolute;inset:40% 30% 0;background:saddlebrown"></div></body>');
    const frameAssetId = await storePicture(await page.screenshot());
    const [id, kitchen, porch] = [randomUUID(), randomUUID(), randomUUID()];
    const create = (kind: string, key: string, data: object): Op => ({ op: "create", kind, id: key, projectId: kind === "project" ? null : id, data: { ...data } });
    const scene = (order: string, title: string, action: string) => ({ order, title, status: "open", action, sound: "", frameAssetId });
    const beat = (sceneId: string, order: string, speaker: string, line: string) => ({ sceneId, order, speaker, line, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
    await post("/api/changes", {
      id: randomUUID(),
      label: "A film to shoot",
      ops: [
        create("project", id, { type: "commercial", title: "The Long Boil", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }),
        create("scene", kitchen, scene("a0", "Kitchen", "A pot boils over")),
        create("scene", porch, scene("a1", "Porch", "Rain")),
        create("beat", randomUUID(), beat(kitchen, "a0", "Karen", line)),
        create("beat", randomUUID(), beat(kitchen, "a1", "Gail", "Not any more.")),
        create("beat", randomUUID(), beat(porch, "a0", "Narrator", "Nobody ate that night.")),
      ],
    });
    await page.addInitScript(() => {
      sessionStorage.setItem("alm.launched", "1");
      sessionStorage.setItem("alm.open", "1");
    });
    await page.goto(`${APP}/p/${id}/produce`);
    return new Film(page, id);
  }

  async all<K extends Kind>(kind: K): Promise<EntityOf<K>[]> {
    const [mine, studio] = await Promise.all([`scope=project&project=${this.id}`, "scope=studio&since=1"].map(async (scope) => {
      const response = await fetch(`${API}/api/sync?${scope}`);
      return parseEntities(syncResponse.parse(await response.json()).entities);
    }));
    const found = new Map([...(studio ?? []), ...(mine ?? [])].map((one) => [one.id, one]));
    return [...found.values()].filter((one): one is Entity & EntityOf<K> => one.kind === kind && !one.deleted && one.projectId === this.id);
  }

  /** What the director does somewhere else. */
  async patch(id: string, patch: object): Promise<void> {
    const response = await fetch(`${API}/api/sync?scope=project&project=${this.id}`);
    const now = parseEntities(syncResponse.parse(await response.json()).entities).find((one) => one.id === id);
    await post("/api/changes", { id: randomUUID(), label: "Changed", ops: [{ op: "patch", id, baseRev: now?.rev ?? 0, patch }] });
  }

  /** Every scene is Ready, as after the last card. */
  async ready(): Promise<void> {
    const scenes = await this.all("scene");
    await post("/api/changes", { id: randomUUID(), label: "Ready", ops: scenes.map(({ id, rev }) => ({ op: "patch", id, baseRev: rev, patch: { status: "approved" } })) });
  }

  /** What was bought, by how it ended. */
  async bought(): Promise<(string | undefined)[]> {
    return (await this.all("job")).filter(({ data }) => data.type === "generate").map(({ data }: { data: DataOf<"job"> }) => data.paid?.state);
  }

  row(index: number): Locator {
    return this.page.locator(".shot-row").nth(index);
  }

  /** Presses the one button that spends, once it says how much. */
  async approve(): Promise<void> {
    const button = this.page.getByRole("button", { name: /^Approve \d/ });
    await expect(button).toBeEnabled();
    await button.click();
  }

  async suggest(): Promise<void> {
    await this.page.getByRole("button", { name: "Only suggest the shots" }).click();
    await expect(this.page.locator(".shot-row")).toHaveCount(3);
  }
}
