// The whole thing: the real server with a damaged database, and the page of somebody who was writing.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "../src/test/browser";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
/** What `stack.ts` built before the first test. */
const web = join(repo, ".run/e2e-app");
const binary = join(process.env.CARGO_TARGET_DIR ?? join(repo, "target"), "debug", "alm-api");

const freePort = (): Promise<number> =>
  new Promise((done) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => done(typeof address === "object" && address ? address.port : 0));
    });
  });

/** A studio of its own, because this one gets broken. It is always at the same address, as an app that is started again. */
class Machine {
  readonly folder = mkdtempSync(join(tmpdir(), "alm-recovery-"));
  readonly data = join(this.folder, "data");
  private server: ChildProcess | undefined;

  constructor(private readonly port: number) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  async start(): Promise<void> {
    const before = this.backups.length;
    const env = { ...process.env, ALM_BIND: `127.0.0.1:${this.port}`, ALM_DATA_DIR: this.data, ALM_MEDIA_DIR: join(this.folder, "media"), ALM_WEB_DIR: web };
    this.server = spawn(binary, [], { env, stdio: "ignore" });
    await expect.poll(() => fetch(`${this.url}/api/health`).then(({ ok }) => ok, () => false)).toBe(true);
    // It makes one right after each start.
    await expect.poll(() => this.backups.length).toBeGreaterThan(before);
  }

  get backups(): string[] {
    const folder = join(this.data, "backups");
    return existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".json")) : [];
  }

  async kill(): Promise<void> {
    const { server } = this;
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const gone = new Promise((done) => server.once("exit", done));
    server.kill("SIGKILL");
    await gone;
  }

  async call(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const init = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify(body) };
    const response = await fetch(this.url + path, init);
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
    return (await response.json()) as Record<string, unknown>;
  }
}

let machine: Machine;
test.beforeEach(async () => {
  machine = new Machine(await freePort());
});
test.afterEach(async () => {
  await machine.kill();
  rmSync(machine.folder, { recursive: true, force: true });
});

test("a line he wrote after the last backup survives a broken database, and he is told", async ({ page }, info) => {
  test.setTimeout(120_000);
  await machine.start();
  const [project, scene, beat] = [randomUUID(), randomUUID(), randomUUID()];
  const create = (kind: string, id: string, data: object) => ({ op: "create", kind, id, projectId: kind === "project" ? null : project, data });
  await machine.call("/api/changes", {
    id: randomUUID(),
    label: "Seed",
    ops: [
      create("project", project, { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }),
      create("scene", scene, { order: "a0", title: "The tree", status: "open", action: "", sound: "" }),
      create("beat", beat, { sceneId: scene, order: "a0", line: "It is ten p.m.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] }),
    ],
  });
  // The backup of this start has the film, and nothing he writes from here on.
  await machine.kill();
  await machine.start();
  const line = async () => {
    const { entities } = (await machine.call(`/api/sync?scope=project&project=${project}`)) as { entities: { id: string; data: { line?: string } }[] };
    return entities.find(({ id }) => id === beat)?.data.line;
  };

  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${machine.url}/p/${project}/write`);
  const field = page.locator('[data-script="page"] textarea').filter({ hasText: "It is ten p.m." });
  const words = page.locator('[data-script="page"]');
  await expect(field).toBeVisible();
  await field.click();
  await page.keyboard.press("End");
  await page.keyboard.type(" And the tree is gone.");
  await expect.poll(line).toBe("It is ten p.m. And the tree is gone.");

  await machine.kill();
  for (const beside of ["", "-wal", "-shm"]) rmSync(join(machine.data, `studio.db${beside}`), { force: true });
  writeFileSync(join(machine.data, "studio.db"), "This is no database any more.".repeat(1000));
  // He goes on writing while it is away.
  await page.keyboard.type(" So is the car.");
  await machine.start();

  const notice = page.getByRole("alertdialog", { name: "ALM came back from a backup" });
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(notice).toContainText("Spending is stopped.");
  await expect(notice).toContainText(join(machine.data, "quarantine"));
  await expect.poll(line, { timeout: 30_000 }).toBe("It is ten p.m. And the tree is gone. So is the car.");
  // They never left the page either.
  await expect.poll(() => words.locator("textarea").evaluateAll((all) => all.map((each) => (each as HTMLTextAreaElement).value))).toContain("It is ten p.m. And the tree is gone. So is the car.");
  for (const width of [1200, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await expect(notice).toBeInViewport({ ratio: 0.99 });
    await page.screenshot({ path: info.outputPath(`notice-${width}.png`) });
  }
  await notice.getByRole("button").click();
  await expect(notice).toBeHidden();
  expect(await machine.call("/api/recovery")).toEqual({ epoch: 1, recovery: null });
});
