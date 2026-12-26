import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, type Page, test as base } from "../../test/browser";
import { type EntityOf, type Entity, parseEntities } from "../../protocol";
import { syncResponse } from "../../protocol/wire";

/**
 * WebKit sometimes never opens a page on a busy Mac. It says so after half a minute here, and not after
 * the ten minutes that a render may take, so the retry comes at once.
 */
export const test = base.extend({
  page: [
    async ({ context }, use) => {
      await use(await context.newPage());
    },
    { scope: "test", timeout: 30_000 },
  ],
});

const API = process.env.ALM_E2E_API ?? "";
const APP = process.env.ALM_E2E_URL ?? "";

async function read(path: string): Promise<Entity[]> {
  const response = await fetch(API + path);
  return parseEntities(syncResponse.parse(await response.json()).entities);
}

/** The demo's two minute film, as the studio has it now. */
export class CutFilm {
  private constructor(readonly id: string) {}

  static async find(): Promise<CutFilm> {
    const project = (await read("/api/sync?scope=studio")).find((each) => each.kind === "project" && each.data.title === "Eleven Minutes");
    if (!project) throw new Error("The demo has no film to cut.");
    return new CutFilm(project.id);
  }

  async cuts(): Promise<EntityOf<"cut">[]> {
    const cuts = (await read(`/api/sync?scope=project&project=${this.id}`)).filter((each): each is EntityOf<"cut"> & Entity => each.kind === "cut" && each.data.sections.length > 0);
    return cuts.sort((a, b) => a.data.number - b.data.number);
  }

  async latest(): Promise<EntityOf<"cut">> {
    const cut = (await this.cuts()).at(-1);
    if (!cut) throw new Error("There is no cut yet.");
    return cut;
  }

  async asset(id: string): Promise<EntityOf<"asset">["data"]> {
    const found = (await read("/api/sync?scope=studio")).find((each) => each.id === id);
    if (found?.kind !== "asset") throw new Error("That file is not in the studio.");
    return found.data;
  }

  async exports(cutId: string): Promise<EntityOf<"job">[]> {
    const jobs = (await read(`/api/sync?scope=project&project=${this.id}`)).filter((each): each is EntityOf<"job"> & Entity => each.kind === "job");
    return jobs.filter(({ data }) => data.type === "export" && data.input.cutId === cutId).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  /** A change to a cut from another of his devices. */
  async patch(id: string, patch: Partial<EntityOf<"cut">["data"]>): Promise<void> {
    await this.send(id, (await this.cuts()).find((each) => each.id === id)?.rev, patch);
  }

  /** What he decides about somebody's likeness, in the library on another device. */
  async decide(name: string, likeness: EntityOf<"character">["data"]["likeness"]): Promise<void> {
    const person = (await read("/api/sync?scope=studio")).find((each) => each.kind === "character" && each.data.name === name);
    if (!person) throw new Error(`${name} is not in the demo.`);
    if (person.kind === "character" && person.data.likeness !== likeness) await this.send(person.id, person.rev, { likeness });
  }

  private async send(id: string, baseRev: number | undefined, patch: object): Promise<void> {
    const response = await fetch(`${API}/api/changes`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-ALM": "1" },
      body: JSON.stringify({ id: crypto.randomUUID(), label: "Change it elsewhere", ops: [{ op: "patch", id, baseRev, patch }] }),
    });
    expect(response.ok).toBe(true);
  }

  async retitle(cutId: string, sectionId: string, title: string): Promise<void> {
    const sections = (await this.cuts()).find(({ id }) => id === cutId)?.data.sections ?? [];
    await this.patch(cutId, { sections: sections.map((section) => (section.id === sectionId && section.type === "card" ? { ...section, text: { ...section.text, title } } : section)) });
  }

  /** The demo's voices are made while the first test starts. A cut made before that is shorter. */
  private async voiced(): Promise<void> {
    const busy = async () => (await read(`/api/sync?scope=project&project=${this.id}`)).filter((each) => each.kind === "job" && (each.data.status === "queued" || each.data.status === "running")).length;
    await expect.poll(busy, { timeout: 180_000 }).toBe(0);
  }

  async open(page: Page, query = ""): Promise<void> {
    await this.voiced();
    await page.addInitScript(() => {
      sessionStorage.setItem("alm.launched", "1");
      sessionStorage.setItem("alm.open", "1");
    });
    await page.goto(`${APP}/p/${this.id}/edit${query}`);
    await expect(page.locator(".cut")).toBeVisible();
    await expect(page.locator(".alm-stage-time")).toContainText(/\/ [1-9]/);
    await expect(page.locator(".alm-strip")).toBeVisible();
  }

  /** Another room, or another lens of Edit, at the same frame. */
  async go(page: Page, to: "Edit" | "Publish" | "Picture" | "Sound" | "Captions" | "Review"): Promise<void> {
    if (to === "Edit" || to === "Publish") {
      await page.getByRole("navigation", { name: "Rooms" }).getByRole("link", { name: to, exact: true }).click();
      await expect(page.getByRole("region", { name: to, exact: true }).locator(".cut")).toBeVisible();
    } else await page.locator(".cut-head .segmented").getByText(to, { exact: true }).click();
  }

  /** A fresh cut of the storyboard, so no test depends on another. */
  async freshCut(page: Page): Promise<EntityOf<"cut">> {
    const before = (await this.cuts()).length;
    const first = page.getByRole("button", { name: "Cut it" });
    if (before === 0) await first.click();
    else {
      await page.locator(".cut-name").click();
      await page.getByRole("menuitem", { name: "New cut from the storyboard" }).click();
    }
    await expect.poll(async () => (await this.cuts()).length).toBe(before + 1);
    await page.keyboard.press("k");
    // The strip eases from the length of the last cut to this one. A click before that lands elsewhere.
    await page.waitForTimeout(700);
    return this.latest();
  }
}

/** Where a frame is on the strip while the whole film fits. */
export async function placeOf(page: Page, frame: number, frames: number): Promise<{ x: number; y: number }> {
  const box = await page.locator(".alm-strip").boundingBox();
  if (!box) throw new Error("There is no strip.");
  return { x: box.x + 6 + (frame * (box.width - 14)) / frames, y: box.y + 50 };
}

export const framesOf = ({ data }: EntityOf<"cut">): number => data.sections.reduce((sum, { frames }) => sum + frames, 0);

export function spanOf({ data }: EntityOf<"cut">, id: string): { at: number; frames: number } {
  const index = data.sections.findIndex((section) => section.id === id);
  return { at: data.sections.slice(0, index).reduce((sum, { frames }) => sum + frames, 0), frames: data.sections[index]?.frames ?? 0 };
}

/** One hash for each decoded frame of a finished file. */
export async function hashesOf(sha256: string): Promise<string[]> {
  const folder = await mkdtemp(join(tmpdir(), "alm-e2e-"));
  try {
    const file = join(folder, "film.mp4");
    const response = await fetch(`${API}/media/${sha256}`);
    await writeFile(file, new Uint8Array(await response.arrayBuffer()));
    const { stdout } = await promisify(execFile)("ffmpeg", ["-loglevel", "error", "-i", file, "-map", "0:v", "-f", "framemd5", "-"], { maxBuffer: 64e6 });
    return stdout.split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1)?.trim() ?? "");
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
