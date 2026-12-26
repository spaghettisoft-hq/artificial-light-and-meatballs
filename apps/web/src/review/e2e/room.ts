import { randomUUID } from "node:crypto";
import { expect, type Page } from "../../test/browser";
import { type DataOf, type Entity, type EntityOf, type Kind, type Op, parseEntities } from "../../protocol";
import { syncResponse } from "../../protocol/wire";

export const API = process.env.ALM_E2E_API ?? "";
const URL_OF_APP = process.env.ALM_E2E_URL ?? "";

async function read(path: string): Promise<Entity[]> {
  const response = await fetch(API + path);
  return parseEntities(syncResponse.parse(await response.json()).entities);
}

export async function change(label: string, ops: Op[]): Promise<void> {
  const response = await fetch(`${API}/api/changes`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-ALM": "1" },
    body: JSON.stringify({ id: randomUUID(), label, ops }),
  });
  if (!response.ok) throw new Error(await response.text());
}

/** The Last Fork, as the studio has it now. */
export class Film {
  private constructor(readonly id: string) {}

  static async find(): Promise<Film> {
    const project = (await read("/api/sync?scope=studio")).find((each) => each.kind === "project" && each.data.title === "The Last Fork");
    if (!project) throw new Error("The demo has no Last Fork.");
    return new Film(project.id);
  }

  async all<K extends Kind>(kind: K): Promise<EntityOf<K>[]> {
    const entities = await read(`/api/sync?scope=project&project=${this.id}`);
    return entities.filter((each): each is Entity & EntityOf<K> => each.kind === kind);
  }

  async notes(body: RegExp): Promise<EntityOf<"note">[]> {
    return (await this.all("note")).filter(({ data }) => body.test(data.body));
  }

  /** A new cut like the latest one, waiting for its verdict. */
  async addCut(over: Partial<DataOf<"cut">> = {}): Promise<{ id: string; name: string }> {
    const [latest] = (await this.all("cut")).filter(({ data }) => data.renderAssetId).sort((a, b) => b.data.number - a.data.number);
    if (!latest) throw new Error("The demo has no cut.");
    const number = latest.data.number + 1;
    const id = randomUUID();
    // Nobody has listened to the new one yet.
    const { soundCheck: _heard, ...like } = latest.data;
    const data = { ...like, name: `Cut ${number}`, number, parentId: latest.id, status: "ready", ...over };
    await change("Add a cut", [{ op: "create", kind: "cut", id, projectId: this.id, data }]);
    return { id, name: data.name };
  }

  /** Opens Review, in Edit, on this device as it would be after a while of use. */
  async open(page: Page, query = ""): Promise<void> {
    await page.addInitScript(() => {
      sessionStorage.setItem("alm.launched", "1");
      sessionStorage.setItem("alm.open", "1");
    });
    await page.goto(`${URL_OF_APP}/p/${this.id}/edit?view=review${query.replace("?", "&")}`);
    await expect(page.locator(".review")).toBeVisible();
    await expect(page.locator(".alm-stage-time")).toContainText(/\/ [1-9]/);
    // The strip is there once the film is.
    await expect(page.locator(".alm-strip")).toBeVisible();
  }
}

/** The field in the room. There is another on the picture for full screen. */
export const composer = (page: Page) => page.locator(".review .composer textarea");
export const rows = (page: Page, stage: string) => page.locator(`.note[data-stage="${stage}"]`);
export const isPlaying = (page: Page) => page.locator(".alm-stage-play").getByRole("button", { name: "Pause" });
