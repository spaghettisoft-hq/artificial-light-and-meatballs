import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "../../test/browser";
import type { Scene } from "../../../../worker/test/fake-agents";
import { unsaidLines } from "../../film";
import { type DataOf, type Entity, type EntityOf, type Kind, parseEntities } from "../../protocol";
import { syncResponse } from "../../protocol/wire";
import { SCENES } from "./writers";

const api = (): string => process.env.ALM_E2E_API ?? "";

/** As the director's own page calls it, with no agent's name. */
async function post(path: string, body: object): Promise<Record<string, unknown>> {
  const response = await fetch(api() + path, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`${path}: ${await response.text()}`);
  return response.json() as Promise<Record<string, unknown>>;
}

/** Everybody in the studio's cast, which every film shares. */
export async function cast(): Promise<EntityOf<"character">[]> {
  const response = await fetch(`${api()}/api/sync?scope=studio`);
  const all = parseEntities(syncResponse.parse(await response.json()).entities);
  return all.filter((one): one is Entity & EntityOf<"character"> => one.kind === "character" && !one.deleted);
}

/** Sends home whoever a test cast, and nobody who was there before it. */
export async function sendHome(before: ReadonlySet<string>): Promise<void> {
  const added = (await cast()).filter(({ id }) => !before.has(id));
  if (added.length === 0) return;
  await post("/api/changes", { id: randomUUID(), label: "Send the cast home", ops: added.map(({ id, rev }) => ({ op: "delete", id, baseRev: rev })) });
}

/** One film as the studio has it, for what the page can't show. */
export class Project {
  constructor(readonly id: string) {}

  async all<K extends Kind>(kind: K): Promise<EntityOf<K>[]> {
    return (await this.entities()).filter((one): one is Entity & EntityOf<K> => one.kind === kind);
  }

  /** The one he just made, once it has reached the studio. */
  async find<K extends Kind>(kind: K, isIt: (data: EntityOf<K>["data"]) => boolean): Promise<EntityOf<K>> {
    const look = async () => (await this.all(kind)).find(({ data }) => isIt(data));
    await expect.poll(look, { message: `a ${kind}` }).toBeDefined();
    const found = await look();
    if (!found) throw new Error(`The ${kind} went away again.`);
    return found;
  }

  /** The lines that still wait for a scratch voice. */
  async unsaid(): Promise<string[]> {
    return unsaidLines(await this.entities(), { projectId: this.id }).map(({ text }) => text);
  }

  async run(type: "export", input: object): Promise<DataOf<"job">> {
    const id = randomUUID();
    await post("/api/jobs", { id, type, projectId: this.id, input });
    const job = async () => (await this.all("job")).find((one) => one.id === id)?.data;
    await expect.poll(async () => (await job())?.status, { timeout: 180_000 }).toMatch(/succeeded|failed/);
    const done = await job();
    if (!done || done.status === "failed") throw new Error(done?.error ?? "The job is gone.");
    return done;
  }

  async file(assetId: string): Promise<Buffer> {
    const { data } = (await this.all("asset")).find(({ id }) => id === assetId) ?? {};
    const response = await fetch(`${api()}/media/${data?.sha256}`);
    if (!response.ok) throw new Error(`The file is not there: ${response.status}`);
    return Buffer.from(await response.arrayBuffer());
  }

  private async entities(): Promise<Entity[]> {
    const parts = await Promise.all([`scope=project&project=${this.id}`, "scope=studio&since=1"].map(async (query) => {
      const response = await fetch(`${api()}/api/sync?${query}`);
      return parseEntities(syncResponse.parse(await response.json()).entities);
    }));
    const all = new Map(parts.flat().map((one) => [one.id, one]));
    return [...all.values()].filter((one) => !one.deleted && (one.projectId === null || one.projectId === this.id));
  }
}

/** A sine wave is not much of a tune, but nobody has to clear it. */
export function tune(name: string, hertz: number, seconds = 24): { name: string; mimeType: string; buffer: Buffer } {
  const rate = 48_000;
  const samples = Buffer.alloc(rate * seconds * 2);
  for (let at = 0; at < rate * seconds; at += 1) samples.writeInt16LE(Math.round(3000 * Math.sin((2 * Math.PI * hertz * at) / rate)), at * 2);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.length, 40);
  return { name, mimeType: "audio/wav", buffer: Buffer.concat([header, samples]) };
}

/** Tells the pretend agents what comes next, before what they already know. */
export async function direct(scenes: readonly Scene[]): Promise<void> {
  await writeFile(join(process.env.ALM_E2E_AGENTS ?? "", "scenes.json"), JSON.stringify([...scenes, ...SCENES]));
}
