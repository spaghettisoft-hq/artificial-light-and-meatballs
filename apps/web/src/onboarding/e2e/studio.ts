import { spawn } from "node:child_process";
import { chmodSync, existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { fakeAgents } from "../../../../worker/test/fake-agents";
import { type EntityOf, type Kind, parseEntities } from "../../protocol";
import type { ProviderCap, SettingsResponse } from "../../protocol/settings";
import { expect, type Page, test as base } from "../../test/browser";
import { openStack, repo } from "../../test/open-stack";

/** One call that would have left this computer. */
export type Call = { who: string; method: string; path: string; body: Record<string, unknown> };

/** A studio of its own for one test, asked the way the director's own page asks it. */
export class Studio {
  constructor(readonly url: string, private readonly dataDir: string) {}

  private async read(path: string): Promise<unknown> {
    const response = await fetch(this.url + path);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return response.json();
  }

  place = async () => ((await this.read("/api/settings")) as SettingsResponse).settings.onboarding;

  async cap(provider: string): Promise<ProviderCap | undefined> {
    return ((await this.read("/api/providers/caps")) as { caps: ProviderCap[] }).caps.find((cap) => cap.provider === provider);
  }

  async all<K extends Kind>(kind: K, project?: string): Promise<EntityOf<K>[]> {
    const { entities } = (await this.read(`/api/sync?${project ? `scope=project&project=${project}` : "scope=studio"}`)) as { entities: unknown[] };
    return parseEntities(entities).filter((each) => each.kind === kind && !each.deleted) as EntityOf<K>[];
  }

  /** Everything of one kind in the only film. */
  async inFilm<K extends Kind>(kind: K): Promise<EntityOf<K>[]> {
    const [film] = await this.all("project");
    return film ? this.all(kind, film.id) : [];
  }

  jobs = async (type: string) => (await this.inFilm("job")).filter(({ data }) => data.type === type);

  /** The first line of the only film. */
  async line(): Promise<EntityOf<"beat">["data"] | undefined> {
    return (await this.inFilm("beat"))[0]?.data;
  }

  /** A worker that died still has its job for a minute. This says that the minute is over. */
  expireLeases(): void {
    const database = new DatabaseSync(join(this.dataDir, "studio.db"), { timeout: 5_000 });
    try {
      database.exec("update job_leases set expires_at = 0");
    } finally {
      database.close();
    }
  }
}

/** Everybody outside, on this machine. No test here can reach anybody real, and none can spend anything. */
export class Outside {
  readonly calls: Call[] = [];
  /** What a question to a model, or a paid job, is answered with. Until a test says, it is never answered. */
  answer: (response: ServerResponse, call: Call) => void = () => undefined;
  private readonly server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += String(chunk);
    const [, who = "", ...rest] = (request.url ?? "").split("/");
    const call: Call = { who, method: request.method ?? "", path: `/${rest.join("/")}`, body: text ? (JSON.parse(text) as Call["body"]) : {} };
    this.calls.push(call);
    // Nothing is installed here: neither of the programs that run a model on this computer.
    if (call.method === "GET") return void response.writeHead(503).end();
    this.answer(response, call);
  });

  async open(): Promise<Record<string, string>> {
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    const here = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return { "https://api.openai.com/v1": `${here}/openai`, "https://queue.fal.run": `${here}/fal`, "https://api.fal.ai/v1": `${here}/fal`, "http://127.0.0.1:11434/v1": `${here}/ollama`, "http://127.0.0.1:1234/v1": `${here}/lmstudio` };
  }

  /** What was sent to somebody. */
  to = (who: string): Call[] => this.calls.filter((call) => call.who === who && call.method !== "GET");

  close(): void {
    this.server.closeAllConnections();
    this.server.close();
  }
}

type Agents = Awaited<ReturnType<typeof fakeAgents>>;

/** The real worker as the app starts it, with everybody it could reach replaced. */
export class Worker {
  private process: ReturnType<typeof spawn> | undefined;
  private gone: Promise<void> = Promise.resolve();
  private log = "";

  constructor(readonly agents: Agents, private readonly folder: string, private readonly stack: { sessionFile: string; dataDir: string }, private readonly addresses: Record<string, string>) {}

  async start(): Promise<void> {
    const source = (path: string): string => pathToFileURL(join(repo, "apps/worker", path)).href;
    const higgsfield = join(import.meta.dirname, "fake-higgsfield.mjs");
    chmodSync(higgsfield, 0o755);
    this.log = "";
    const child = spawn(process.execPath, ["--import", source("src/resolve.ts"), "--import", source("test/outside.ts"), join(repo, "apps/worker/src/main.ts"), "--supervised"], {
      env: {
        ...process.env, ALM_SESSION_FILE: this.stack.sessionFile, ALM_WORK_DIR: join(this.folder, "work"), ALM_WORKER_NAME: "e2e", ALM_TEST_OUTSIDE: JSON.stringify(this.addresses),
        ALM_CONCURRENCY: "voice=0,render=0,export=0,transcribe=0,icon=0,draw=0,produce=0", ALM_DRAIN_SECONDS: "1", ALM_HIGGSFIELD: higgsfield, HIGGSFIELD_FAKE_LEDGER: this.ledger,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.process = child;
    this.gone = new Promise((resolve) => child.once("exit", () => resolve()));
    child.stderr.on("data", (chunk: Buffer) => {
      this.log += String(chunk);
      if (process.env.ALM_E2E_LOUD) process.stderr.write(chunk);
    });
    const tell = (message: object): void => void child.stdin.write(`${JSON.stringify(message)}\n`);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const message = JSON.parse(line) as { type: string; id: string; slot: string };
      if (message.type === "hello") tell({ type: "start" });
      if (message.type !== "secret") return;
      // The app hands over the keys. Here they are in the file that ALM has where there is no keychain.
      const file = join(this.stack.dataDir, "secrets.json");
      const { keys = {} } = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { keys?: Record<string, string> }) : {};
      tell({ type: "secret", id: message.id, value: keys[message.slot] ?? null });
    });
    await expect.poll(() => this.log.includes('"ready"'), { message: "The worker is ready", timeout: 30_000 }).toBe(true);
  }

  private get ledger(): string {
    return join(this.folder, "higgsfield.jsonl");
  }

  /** What was asked of Higgsfield. Looking at the account sends nothing and isn't in it. */
  higgsfield(): string[][] {
    if (!existsSync(this.ledger)) return [];
    return readFileSync(this.ledger, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string[]).filter(([what]) => what !== "account");
  }

  /** From one moment to the next, as when the power goes. */
  async kill(): Promise<void> {
    this.process?.kill("SIGKILL");
    await this.gone;
  }

  async stop(): Promise<void> {
    this.process?.stdin?.end();
    const late = setTimeout(() => this.process?.kill("SIGKILL"), 5_000);
    await this.gone;
    clearTimeout(late);
    const strangers = this.log.split("\n").filter((line) => line.includes("WENT OUTSIDE"));
    expect(strangers, "Nobody real is ever asked").toEqual([]);
  }
}

type Own = { stack: Awaited<ReturnType<typeof openStack>>; studio: Studio; outside: Outside; worker: Worker };

/** Each test has a studio that nobody has ever opened. One that asks for a `worker` gets one that is running. */
export const test = base.extend<Own>({
  stack: async ({ page }, use) => {
    const stack = await openStack(["--onboarding", "--no-seed", "--web", "built"]);
    await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
    try {
      await use(stack);
    } finally {
      await page.close();
      await stack.stop();
    }
  },
  studio: async ({ stack }, use) => use(new Studio(stack.url, stack.dataDir)),
  // Playwright reads the first argument to learn what this one needs, which is nothing.
  outside: async ({}, use) => {
    const outside = new Outside();
    try {
      await use(outside);
    } finally {
      outside.close();
    }
  },
  worker: async ({ stack, outside }, use) => {
    const folder = await mkdtemp(join(tmpdir(), "alm-e2e-onboarding-"));
    const agents = await fakeAgents(folder);
    // Claude is signed in, and the two others aren't. The pretend Codex never says so of itself.
    await agents.play([{ when: "…", signedOut: "agy", fail: "Nobody said what to write." }]);
    await writeFile(join(folder, "bin/codex"), "#!/bin/sh\necho 'Not logged in' >&2\nexit 1\n");
    const worker = new Worker(agents, folder, stack, await outside.open());
    await worker.start();
    try {
      await use(worker);
    } finally {
      await worker.stop();
      await rm(folder, { recursive: true, force: true, maxRetries: 3 });
    }
  },
});

export const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name });
export const heading = (page: Page, name: string) => expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
