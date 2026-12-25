// What the worker knows when the API comes back from a backup while it runs. The worker goes on, so it has to notice.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, beforeEach, it } from "node:test";
import { Http } from "../src/http.ts";
import { Library } from "../src/library.ts";

type Row = { id: string; projectId: string | null; rev: number; seq: number; title: string };
type Studio = { epoch: number; rows: readonly Row[] };

const FILM = "p1";
const film = (rev: number, seq: number, title: string): Row => ({ id: FILM, projectId: null, rev, seq, title });
const scene = (id: string, rev: number, seq: number, title: string): Row => ({ id, projectId: FILM, rev, seq, title });

let studio: Studio;
let asked: string[];
/** Runs before a read is answered, with its scope. */
let onRead: (scope: string) => void;

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://studio.test");
  asked.push(url.search);
  const scope = url.searchParams.get("scope") ?? "";
  onRead(scope);
  const since = Number(url.searchParams.get("since") ?? 0);
  const rows = studio.rows.filter(({ projectId, seq }) => seq > since && (scope === "studio" ? projectId === null : projectId === FILM));
  const entities = rows.map(({ id, projectId, rev, title }) => ({
    id,
    kind: projectId === null ? "project" : "scene",
    projectId,
    rev,
    deleted: false,
    updatedAt: "2026-12-24T12:00:00Z",
    updatedBy: { type: "owner", name: "Director" },
    data: projectId === null
      ? { type: "commercial", title, stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }
      : { order: "a0", title, status: "open", action: "", sound: "" },
  }));
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({ seq: Math.max(0, ...studio.rows.map(({ seq }) => seq)), epoch: studio.epoch, entities }));
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
after(() => server.close());

const open = () => new Library(new Http(async () => ({ origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }), "mini"));
const titles = async (library: Library) => (await library.project(FILM)).flatMap((one) => ("title" in one.data ? [`${one.id} ${one.data.title}`] : [])).sort();

beforeEach(() => {
  asked = [];
  onRead = () => undefined;
  studio = { epoch: 0, rows: [film(3, 4, "The window"), scene("s1", 5, 5, "Lost later"), scene("s2", 1, 6, "Only before")] };
});

it("starts over when the API came back from a backup, also when it has more changes than before by now", async () => {
  const library = open();
  assert.deepEqual(await titles(library), ["p1 The window", "s1 Lost later", "s2 Only before"]);
  // The revisions are lower again, and the last change is past the one the worker saw.
  studio = { epoch: 1, rows: [film(1, 1, "The old window"), scene("s1", 2, 3, "From the backup"), scene("s3", 1, 9, "New since")] };
  assert.deepEqual(await titles(library), ["p1 The old window", "s1 From the backup", "s3 New since"]);
  assert.equal(library.known("s2"), undefined);
  // From here on it only asks for what changed.
  asked = [];
  await titles(library);
  assert.deepEqual(asked.sort(), ["?scope=project&project=p1&since=9", "?scope=studio&since=9"]);
});

it("still starts over when the API has fewer changes than before", async () => {
  const library = open();
  await titles(library);
  studio = { epoch: 0, rows: [film(1, 1, "The old window")] };
  assert.deepEqual(await titles(library), ["p1 The old window"]);
});

it("has everything when the API comes back between two reads of one question", async () => {
  for (const last of ["studio", "project"]) {
    const library = open();
    const before = studio;
    await titles(library);
    const now: Studio = { epoch: 1, rows: [film(1, 1, "The old window"), scene("s1", 2, 3, "From the backup"), scene("s3", 1, 9, "New since")] };
    onRead = (scope) => (studio = scope === last || studio === now ? now : before);
    assert.deepEqual(await titles(library), ["p1 The old window", "s1 From the backup", "s3 New since"], last);
    studio = before;
    onRead = () => undefined;
  }
});
