import { randomUUID } from "node:crypto";
import { type BrowserContext, type BrowserType, expect, type Locator, type Page, silence } from "../src/test/browser";
import { type Entity, type HistoryEntry, parseEntities } from "../src/protocol";

export const base = (): string => process.env.ALM_E2E_URL ?? "";

type Step = { op: string; id: string } & Record<string, unknown>;

async function call(path: string, body?: unknown, agent?: string): Promise<unknown> {
  const headers = { "Content-Type": "application/json", "X-ALM": "1", ...(agent && { "X-ALM-Agent": agent }) };
  const init = body === undefined ? {} : { method: "POST", headers, body: JSON.stringify(body) };
  const response = await fetch(base() + path, init);
  if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.json();
}

/** A project of its own for one test, seen from the studio's side. */
export class Studio {
  readonly project = randomUUID();
  readonly scene = randomUUID();
  readonly beats: string[];

  private constructor(count: number) {
    this.beats = Array.from({ length: count }, () => randomUUID());
  }

  static async create(beats = 2): Promise<Studio> {
    const studio = new Studio(beats);
    const { project, scene } = studio;
    await studio.write("Seed", [
      {
        op: "create",
        kind: "project",
        id: project,
        projectId: null,
        data: { type: "commercial", title: "Bench", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false },
      },
    ]);
    // Its own change, so it is never the studio's first. `everything` asks for what came after that.
    await studio.write("Seed lines", [
      { op: "create", kind: "scene", id: scene, projectId: project, data: { order: "a0", title: "A scene", status: "open", action: "", sound: "" } },
      ...studio.beats.map((id, index) => ({
        op: "create",
        kind: "beat",
        id,
        projectId: project,
        data: { sceneId: scene, order: `a${index}`, line: `Line ${index}.`, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] },
      })),
    ]);
    return studio;
  }

  async write(label: string, ops: Step[], agent?: string): Promise<string> {
    const id = randomUUID();
    await call("/api/changes", { id, label, ops }, agent);
    return id;
  }

  entity = async (id: string): Promise<Entity | undefined> => (await this.everything()).find((each) => each.id === id);

  /** Every line and scene there ever was. Only a sync `since` something includes the deleted ones. */
  async everything(): Promise<Entity[]> {
    const found = await call(`/api/sync?scope=project&project=${this.project}&since=1`);
    return parseEntities((found as { entities: unknown[] }).entities).filter(({ kind }) => kind === "beat" || kind === "scene");
  }

  async line(id: string): Promise<string | null> {
    const entity = await this.entity(id);
    return entity?.kind === "beat" && !entity.deleted ? entity.data.line : null;
  }

  async history(id: string): Promise<HistoryEntry[]> {
    return (await call(`/api/entities/${id}/history`)) as HistoryEntry[];
  }

  /** The crew writes over a line. */
  agentWrites = (id: string, line: string) => this.change(id, "Punch up", { op: "patch", patch: { line } }, "Crew");
  agentDeletes = (id: string) => this.change(id, "Cut", { op: "delete" }, "Crew");
  /** The director, on another device. Cmd+Z here does not take that back. */
  elsewhere = (id: string, line: string) => this.change(id, "Edit line", { op: "patch", patch: { line } });

  addLine = (id: string) =>
    this.write(
      "Add line",
      [{ op: "create", kind: "beat", id, projectId: this.project, data: { sceneId: this.scene, order: `b0${Date.now()}1`, line: "Again.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] } }],
      "Crew",
    );

  /** Reads and writes until nobody wrote in between, as an agent would. */
  private async change(id: string, label: string, step: { op: string; patch?: object }, agent?: string): Promise<void> {
    for (let tries = 0; tries < 5; tries += 1) {
      const entity = await this.entity(id);
      if (!entity || entity.deleted) return;
      const done = await this.write(label, [{ ...step, id, baseRev: entity.rev }], agent).then(
        () => true,
        (error: Error) => {
          if (!error.message.includes(": 409 ")) throw error;
          return false;
        },
      );
      if (done) return;
    }
  }

  /** The bare fields of the bench, or the real Write room. */
  address = (place: "fields" | "script"): string => (place === "script" ? `${base()}/p/${this.project}/script` : `${base()}/e2e/bench.html?project=${this.project}`);

  async open(context: BrowserContext): Promise<Page> {
    const page = await context.newPage();
    await benchIsCurrent(page);
    await page.goto(this.address("fields"));
    await expect(page.locator("[data-scene]")).toHaveCount(1);
    await expect.poll(() => page.evaluate(() => window.words.status)).toBe("live");
    return page;
  }

  /** The real Write room, script keys and all. */
  async openScript(context: BrowserContext): Promise<Page> {
    const page = await context.newPage();
    await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
    await page.goto(this.address("script"));
    await expect(page.locator('[data-script="page"] textarea').first()).toBeVisible();
    return page;
  }

  field(page: Page, index = 0): Locator {
    return page.locator(`[data-beat="${this.beats[index]}"] textarea`);
  }
}

/** A page looks at / for the code of a newer release. The bench has code of its own, so it would pass for an old page there. */
export async function benchIsCurrent(page: Page): Promise<void> {
  await page.route((url) => url.pathname === "/", async (route) => route.fulfill({ response: await route.fetch({ url: `${base()}/e2e/bench.html` }) }));
}

/** Opens a browser with its own profile. WebKit's process sometimes hangs before it shows a page. */
export async function launch(browser: BrowserType, profile: string): Promise<BrowserContext> {
  for (let tries = 0; ; tries += 1) {
    try {
      return await silence(await browser.launchPersistentContext(profile, { viewport: { width: 900, height: 700 }, timeout: 12_000 }));
    } catch (error) {
      if (tries === 3) throw error;
    }
  }
}

/** Puts the caret at the end, as a click after the last word does. */
export async function caretAtEnd(field: Locator): Promise<void> {
  await field.click({ timeout: 3000 });
  await field.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(element.value.length, element.value.length));
}

export const settled = (page: Page) => expect.poll(() => page.evaluate(() => window.words.waitingCount)).toBe(0);
