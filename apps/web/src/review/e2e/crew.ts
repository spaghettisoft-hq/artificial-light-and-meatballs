import { randomUUID } from "node:crypto";
import type { Entity, EntityOf, Op } from "../../protocol";

type Fields = Record<string, unknown>;

/**
 * A crew and a panel that follow a script, for tests. They speak docs/protocol.md like the real
 * worker does, so the room can't tell the difference.
 */
export class ScriptedCrew {
  private isOff = false;
  private readonly loop: Promise<void>;
  readonly jobs: EntityOf<"job">[] = [];
  private readonly api: string;
  private readonly paceMs: number;

  /** `paceMs` is how long it works on each note. It can't do a note that says "impossible". */
  constructor(api: string, paceMs = 700) {
    this.api = api;
    this.paceMs = paceMs;
    this.loop = this.run();
  }

  async stop(): Promise<void> {
    this.isOff = true;
    await this.loop;
  }

  private async run(): Promise<void> {
    while (!this.isOff) {
      const response = await fetch(`${this.api}/api/worker/claim`, this.post({ worker: "Crew", types: ["notes", "panel"] }, AbortSignal.timeout(1500))).catch(() => null);
      if (response?.status !== 200) continue;
      const { lease, job } = (await response.json()) as { lease: string; job: EntityOf<"job"> };
      this.jobs.push(job);
      const result = job.data.type === "notes" ? await this.doNotes(job) : await this.sit(job, lease);
      await this.call(`/api/worker/jobs/${job.id}`, { lease, status: "succeeded", result });
    }
  }

  /** Really changes the line or the scene each note is about, so there is a before and an after. */
  private async doNotes(job: EntityOf<"job">): Promise<Fields> {
    const ids = job.data.input.noteIds as string[];
    const waiting = (await this.project(job)).filter((each): each is EntityOf<"note"> => each.kind === "note" && ids.includes(each.id) && ["queued", "sent", "failed"].includes(each.data.state));
    if (waiting.length > 0) await this.change("Started on the notes", waiting.map((note) => patch(note, { state: "working", reply: null })));
    for (const { id } of waiting) {
      await sleep(this.paceMs);
      const now = await this.project(job);
      const note = now.find((each): each is EntityOf<"note"> => each.id === id && each.kind === "note");
      if (note?.data.state !== "working") continue;
      if (/impossible/i.test(note.data.body)) {
        await this.change("Couldn't do a note", [patch(note, { state: "failed", reply: "The scene needs a new take for that. Ask for one in Production." })]);
        continue;
      }
      const { beatId, sceneId } = note.data.target;
      const beat = now.find((each): each is EntityOf<"beat"> => each.kind === "beat" && (beatId ? each.id === beatId : each.data.sceneId === sceneId));
      const changeId = beat && (await this.change("Give the line more air", [patch(beat, { gapFrames: beat.data.gapFrames + 24 })]));
      await this.change("Finished a note", [patch(note, { state: "done", reply: "Added a second of silence before the line.", ...(changeId && { resultChangeId: changeId }) })]);
    }
    return { done: ids, failed: [] };
  }

  private async sit(job: EntityOf<"job">, lease: string): Promise<Fields> {
    const cutId = job.data.input.cutId as string;
    const cut = (await this.project(job)).find((each): each is EntityOf<"cut"> => each.id === cutId && each.kind === "cut");
    const [first, , third] = cut?.data.sections ?? [];
    for (const [fraction, message] of [[0.1, "The panel is watching"], [0.6, "3 of 6 seats are in"]] as const) {
      await this.call(`/api/worker/jobs/${job.id}`, { lease, status: "running", progress: { fraction, message } });
      await sleep(this.paceMs);
    }
    const finding = (seat: string, severity: string, body: string, target: Fields): Op => ({
      op: "create", kind: "note", id: randomUUID(), projectId: job.projectId,
      data: { body, seat, severity, state: "draft", source: "panel", target: { cutId, ...target } },
    });
    await this.change("Screened a cut", [
      finding("coldViewer", "high", "I don't know who the second man is.\nHe walks in at 0:04:00 and nobody says his name.", { start: 96, end: 140, ...(first?.sceneId && { sceneId: first.sceneId }) }),
      finding("continuity", "medium", "The phone moves to the other hand.\nLeft hand at 0:14:00, right hand at 0:15:12.", { start: 336, end: 380, ...(third?.sceneId && { sceneId: third.sceneId }) }),
      finding("pace", "low", "The tarmac holds for longer than the joke needs.\nNine seconds after the punchline.", { start: 700, end: 910 }),
    ]);
    return { noteIds: [], problems: [] };
  }

  private async project(job: EntityOf<"job">): Promise<Entity[]> {
    const response = await fetch(`${this.api}/api/sync?scope=project&project=${job.projectId}`);
    return ((await response.json()) as { entities: Entity[] }).entities;
  }

  private async change(label: string, ops: Op[]): Promise<string> {
    const id = randomUUID();
    await this.call("/api/changes", { id, label, ops });
    return id;
  }

  private async call(path: string, body: unknown): Promise<void> {
    const response = await fetch(this.api + path, this.post(body));
    if (!response.ok) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  }

  private readonly post = (body: unknown, signal?: AbortSignal): RequestInit => ({
    method: "POST",
    headers: { "Content-Type": "application/json", "X-ALM": "1", "X-ALM-Agent": "Crew" },
    body: JSON.stringify(body),
    ...(signal && { signal }),
  });
}

const patch = ({ id, rev }: Entity, fields: Fields): Op => ({ op: "patch", id, baseRev: rev, patch: fields });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
