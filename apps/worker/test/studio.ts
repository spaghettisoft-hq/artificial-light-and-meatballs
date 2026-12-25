import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { FileCache } from "../../../engines/cache.ts";
import type { DataOf, EntityOf, Kind } from "../../web/src/protocol/index.ts";
import { newId, type Op, parseEntities, type PatchOf, syncResponse } from "../../web/src/protocol/index.ts";
import { readConfig } from "../src/config.ts";
import { Files, type NewAsset } from "../src/files.ts";
import { Http } from "../src/http.ts";
import { Library, patchOf } from "../src/library.ts";
import type { Providers } from "../src/providers/index.ts";
import { startWorker } from "../src/start.ts";
import { noRealAgents } from "./fake-agents.ts";
import { signedFor, until } from "./fake-api.ts";
import { quietly } from "./quiet.ts";

/**
 * The real API on a throwaway database, a worker, one project, and what a test needs to use them. `slots` turns
 * off work that a test isn't about, such as `produce=0`.
 */
export async function openStudio(providers?: Providers, slots = "") {
  const folder = await mkdtemp(join(tmpdir(), "alm-studio-"));
  const at = (name: string): string => join(folder, name);
  // A yes to a take also asks a critic, so a test can reach one without meaning to.
  await noRealAgents(at("nobody"));

  const script = fileURLToPath(new URL("../../../scripts/dev-stack.mjs", import.meta.url));
  const stack = spawn(process.execPath, [script, "--json", "--web", "none", "--no-seed"], { stdio: ["ignore", "pipe", quietly] });
  const { api, sessionFile } = await new Promise<{ api: string; sessionFile: string }>((resolve, reject) => {
    stack.stdout?.once("data", (line: Buffer) => resolve(JSON.parse(line.toString())));
    stack.once("exit", () => reject(new Error("The dev stack didn't start.")));
  });
  const worker = await startWorker(readConfig({ ALM_SESSION_FILE: sessionFile, ALM_WORK_DIR: at("work"), ALM_WORKER_NAME: "test-worker", ALM_CONCURRENCY: slots }), undefined, providers);
  after(async () => {
    await worker.stop();
    const gone = new Promise((resolve) => stack.once("exit", resolve));
    stack.kill("SIGTERM");
    await gone;
    await rm(folder, { recursive: true, force: true });
  });

  const http = new Http(signedFor(api), "tester");
  const library = new Library(http);
  const files = new Files(http, new FileCache(at("mine")));
  const projectId = newId();

  /** An edit as the director's page sends it: with no agent's name on it. */
  async function change(label: string, ops: Op[]): Promise<void> {
    const headers = { "x-alm": "1", "content-type": "application/json" };
    const response = await fetch(`${api}/api/changes`, { method: "POST", headers, body: JSON.stringify({ id: newId(), label, ops }) });
    assert(response.ok, await response.text());
  }
  const patch = <K extends Kind>(entity: EntityOf<K>, fields: PatchOf<K>) => change("Test", [patchOf(entity, fields)]);

  async function create<K extends Kind>(kind: K, data: DataOf<K>, id = newId(), project: string | null = kind === "project" ? null : projectId): Promise<EntityOf<K>> {
    await change("Test", [{ op: "create", kind, id, projectId: project, data }]);
    const made = await library.find(kind, id, project);
    assert(made);
    return made;
  }

  async function upload(path: string, facts: Partial<NewAsset> & { silentOnly?: boolean } & Pick<NewAsset, "mime">): Promise<string> {
    return files.upload(path, { name: path.split("/").at(-1) ?? "", workspace: "studio", projectId, rights: "cleared", ...facts } as NewAsset);
  }

  const derived = (id: string) =>
    until(async () => {
      const asset = await library.find("asset", id, null);
      return asset && Object.keys(asset.data.derived).length > 0 && asset;
    }, "an asset to be prepared");

  type Asked = { id?: string; project?: string | null };

  async function jobAt(id: string, statuses: DataOf<"job">["status"][], what: string): Promise<DataOf<"job">> {
    return until(async () => {
      // Finished jobs only show up in a partial sync.
      const { entities } = await http.json(syncResponse, "/api/sync?scope=studio&since=1");
      const job = parseEntities(entities).find((one) => one.id === id);
      return job?.kind === "job" && statuses.includes(job.data.status) && job.data;
    }, what);
  }

  /** Asks for a job. It resolves once ALM has it, so the order of two calls is the order they arrive in. */
  async function ask(type: string, input: object, { id = newId(), project = projectId }: Asked = {}) {
    await http.send("/api/jobs", { method: "POST", json: { id, type, projectId: project, input } });
    return {
      started: () => jobAt(id, ["running", "succeeded", "failed", "cancelled"], `a ${type} job to start`),
      ended: () => jobAt(id, ["succeeded", "failed", "cancelled"], `a ${type} job`),
    };
  }

  /** Asks for a job and waits for its end. */
  async function run(type: string, input: object, asked: Asked = {}): Promise<DataOf<"job">> {
    return (await ask(type, input, asked)).ended();
  }

  /** The same for a job that only the director may ask for. */
  async function asOwner(type: string, input: object, project: string | null = null): Promise<DataOf<"job">> {
    const id = newId();
    const response = await fetch(`${api}/api/jobs`, { method: "POST", headers: { "x-alm": "1", "content-type": "application/json" }, body: JSON.stringify({ id, type, projectId: project, input }) });
    assert(response.ok, await response.text());
    return jobAt(id, ["succeeded", "failed", "cancelled"], `a ${type} job`);
  }

  await create("project", { type: "commercial", title: "The Long Boil", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, projectId);
  return { api, sessionFile, worker, at, folder, http, library, files, projectId, change, patch, create, upload, derived, ask, asOwner, run };
}
