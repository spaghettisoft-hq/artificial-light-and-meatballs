import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import timersPromises from "node:timers/promises";
import type { TestContext } from "node:test";
import { newId } from "../../web/src/protocol/index.ts";
import type { FindSession } from "../src/session.ts";

/** The real clock, which a test that hurries the worker's clock still keeps to. */
const realTimeout = globalThis.setTimeout;
const realNow = performance.now.bind(performance);
/** Waits in real time, however fast the worker's clock runs. */
export const realSleep = (ms: number): Promise<void> => new Promise((resolve) => realTimeout(resolve, ms));

type Report = { id: string; status: string; step?: string; result?: unknown; error?: string; progress?: { fraction: number } };

/** The dev stack signs what goes through its own address, so a test there needs no secret. */
export const signedFor = (origin: string): FindSession => async () => ({ origin });

/** Just enough of the claim and report endpoints to misbehave on purpose. The rest is tested on the real API. */
export async function fakeApi() {
  const queue: { id: string; type: string; input: object }[] = [];
  const reports: Report[] = [];
  const claims: string[][] = [];
  const cancelled = new Set<string>();
  const changes: { id: string; label: string }[] = [];
  /** `cutNext` answers that many changes with headers and half a body. `reuse` says their ids are taken. */
  const uploads: object[] = [];
  /** Each end that `refuseEndings` turned away, with how many reports had arrived by then. */
  const refused: { id: string; reports: number }[] = [];
  const state: { onChange?: () => void; refuseEndings?: boolean; failNext: number; cutNext: number; reuse: boolean; entities: object[] } = { failNext: 0, cutNext: 0, reuse: false, entities: [] };
  const folder = mkdtempSync(join(tmpdir(), "alm-fake-api-"));
  const sessionFile = join(folder, "session.json");
  let secret = randomUUID();
  let turnedAway = 0;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const send = (status: number, body?: unknown): void => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (request.headers.authorization !== `Bearer ${secret}`) {
      turnedAway++;
      return send(401, { error: { code: "unauthorized", message: "ALM has started again." } });
    }
    if (state.failNext > 0) {
      state.failNext--;
      return send(503, {});
    }
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    if (request.url === "/api/worker/claim") {
      claims.push(body.types);
      for (let waited = 0; waited < 20; waited++) {
        const at = queue.findIndex(({ type }) => body.types.includes(type));
        const [job] = at >= 0 && !response.destroyed ? queue.splice(at, 1) : [];
        if (job) return send(200, { lease: newId(), job: jobEntity(job) });
        await realSleep(10);
      }
      return send(204);
    }
    if (request.url?.startsWith("/api/sync")) return send(200, { seq: 1, entities: state.entities });
    if (request.url === "/api/uploads") {
      uploads.push(body);
      return send(200, { assetId: "stored" });
    }
    if (request.url === "/api/changes") {
      changes.push(body);
      state.onChange?.();
      if (state.reuse) return send(422, { error: { code: "id_reused", message: "That id already belongs to a different edit." } });
      if (state.cutNext > 0) {
        state.cutNext--;
        response.writeHead(200, { "content-type": "application/json", "content-length": "100" });
        response.write('{ "seq": 2,');
        realTimeout(() => response.destroy(), 20);
        return;
      }
      return send(200, { seq: 2, entities: [] });
    }
    const id = request.url?.split("/").at(-1) ?? "";
    if (state.refuseEndings && body.status && body.status !== "running") {
      refused.push({ id, reports: reports.length });
      return send(503, {});
    }
    if (cancelled.has(id)) return send(409, { error: { code: "lease_lost", message: "This job has moved on." } });
    reports.push({ id, ...body });
    send(200, {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const tellSession = (): void => writeFileSync(sessionFile, JSON.stringify({ origin, pid: process.pid, agent: secret }));
  tellSession();
  return {
    sessionFile,
    /** From now on it takes another secret, as after a start. `tellSession` writes that one down. */
    changeSecret: () => void (secret = randomUUID()),
    tellSession,
    turnedAway: () => turnedAway,
    reports, claims, cancelled, changes, uploads, refused, state,
    add(type: string, input: object = {}, id = newId()): string {
      queue.push({ id, type, input });
      return id;
    },
    close() {
      server.closeAllConnections();
      server.close();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

function jobEntity({ id, type, input }: { id: string; type: string; input: object }) {
  const data = { type, input, status: "running", attempt: 1 };
  return { id, kind: "job", projectId: null, rev: 2, data, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: { type: "agent", name: "test" } };
}

/** Waits until something is true. */
export async function until<T>(check: () => T | undefined | false | Promise<T | undefined | false>, what: string, ms = 90_000): Promise<T> {
  for (const end = realNow() + ms; realNow() < end; ) {
    const found = await check();
    if (found) return found;
    await realSleep(20);
  }
  throw new Error(`Waited too long for ${what}.`);
}

/** Every limit of time that starts from here on is up when the test says so, however slow the machine is. */
export function holdTheClock({ mock }: TestContext): { timeIsUp: () => void } {
  const limits: AbortController[] = [];
  mock.method(AbortSignal, "timeout", () => {
    const limit = new AbortController();
    limits.push(limit);
    return limit.signal;
  });
  return {
    timeIsUp: () => {
      assert(limits.length > 0, "Nothing has a limit yet.");
      for (const limit of limits.splice(0)) limit.abort(new DOMException("Time is up.", "TimeoutError"));
    },
  };
}

/** How many times faster than real time a hurried clock runs. */
const SPEED = 20;
const realSleepFor = timersPromises.setTimeout;

/**
 * For the rest of the test the worker's clock runs `SPEED` times faster than the real one: every sleep from
 * `node:timers/promises` and `performance.now`. So its leases, looks and backoffs keep their real lengths, and are
 * over sooner. `setTimeout` itself stays real, because `fetch` keeps a timer of its own for the whole process. So do
 * the limit on a request, `until` and the fake API, so a slow machine makes the worker late, never early.
 */
export function hurryTheClock(test: TestContext): void {
  const start = realNow();
  const sleeping = test.mock.method(timersPromises, "setTimeout", <T>(ms?: number, value?: T, options?: Parameters<typeof realSleepFor>[2]) =>
    realSleepFor(Math.ceil((Number(ms) || 0) / SPEED), value, options));
  // Modules that imported a sleep by name see this one only after this, and the real one again after the restore.
  syncBuiltinESMExports();
  test.mock.method(performance, "now", () => start + (realNow() - start) * SPEED);
  test.after(() => {
    sleeping.mock.restore();
    syncBuiltinESMExports();
  });
}
