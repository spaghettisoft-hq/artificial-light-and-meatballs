import { type Unsaid, unsaidLines } from "../film";
import type { Entity } from "../protocol";
import { RequestError, type Store } from "../store";
import { beatsOf, scenesOf } from "../story/read";
import { jobIdFor } from "./job-id";

/** A pause this long means he has finished with a line, or at least stopped to think. */
const PAUSE_MS = 900;
/** Voices asked for and not made yet. Few, because he may change the words before their turn comes. */
const AHEAD = 2;
const TRIES = 2;
const RETRY_MS = 5000;

export type Focus = {
  /** The line the film is on. Voices are made from here on, then for what came before. */
  beatId: () => string | undefined;
  /** The field his caret is in, if it belongs to a line. */
  typing: () => { beatId: string; field: string } | null;
};

/**
 * Keeps a film's scratch voices up with its words. It asks for a few lines at a time and never says
 * so. If nobody answers, the film plays without them.
 */
export class VoiceKeeper {
  /** What the line under his caret says, and when that last changed. */
  private typed = { words: "", at: 0 };
  /** Asked for in this session, and how often. A job can end without a sound, and asking on and on would not help. */
  private readonly asked = new Map<string, { id: string; tries: number }>();
  private readonly sending = new Set<string>();
  /** One request at a time, so lines reach the studio in the order they were chosen. */
  private last: Promise<void> = Promise.resolve();
  private inputs: readonly unknown[] = [];
  private lines: Unsaid[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly stop: () => void;
  private isClosed = false;

  constructor(
    private readonly store: Store,
    private readonly projectId: string,
    private readonly focus: Focus,
  ) {
    this.stop = store.subscribe(this.look);
    this.look();
  }

  close(): void {
    this.isClosed = true;
    this.stop();
    clearTimeout(this.timer);
  }

  /** Safe to call at any time, such as when he moves to another line. */
  readonly look = (): void => {
    if (this.isClosed || !this.store.hasProject(this.projectId)) return;
    this.readLines();
    // Offline there is nobody to ask. The store calls again when the studio is back.
    if (this.store.status !== "live" || this.lines.length === 0) return;
    // Nor is there when local voices are turned off. The film plays without them.
    if (!this.store.tools.speaks) return;
    clearTimeout(this.timer);
    const here = this.focus.beatId();
    const typing = this.focus.typing();
    const pause = typing ? this.pauseIn(typing.beatId) : 0;
    let room = AHEAD - this.waiting();
    let isHeld = false;
    for (const line of this.inOrder(here)) {
      // The line he is on may go ahead of a full queue.
      if (room + (line.beatId === here ? 1 : 0) <= 0) break;
      // Half a name is another person, and that can change who sounds like what in the whole film.
      if (pause > 0 && (typing?.field === "speaker" || typing?.beatId === line.beatId)) {
        isHeld = true;
        continue;
      }
      // The same words further down are the same sound.
      if (!this.mayAsk(nameOf(line))) continue;
      room -= 1;
      this.ask(line);
    }
    if (isHeld) this.timer = setTimeout(this.look, pause);
  };

  private readLines(): void {
    const { store, projectId } = this;
    const project = store.get("project", projectId);
    if (!project) return;
    const parts = [
      scenesOf(store, projectId),
      store.list("beat", projectId),
      store.list("shot", projectId),
      store.list("take", projectId),
      store.list("cut", projectId),
      store.list("asset"),
      store.list("character"),
      store.list("job", projectId),
    ];
    const inputs = [project, ...parts];
    if (inputs.every((input, at) => input === this.inputs[at])) return;
    this.inputs = inputs;
    const entities: Entity[] = [project, ...parts.flat()];
    this.lines = unsaidLines(entities, { projectId });
  }

  /** How much longer to wait for him to finish a line, in milliseconds. */
  private pauseIn(beatId: string): number {
    const { speaker = "", line = "" } = this.store.get("beat", beatId)?.data ?? {};
    const words = `${beatId}|${speaker}|${line}`;
    const now = performance.now();
    if (words !== this.typed.words) this.typed = { words, at: now };
    return Math.max(0, this.typed.at + PAUSE_MS - now);
  }

  /** From the line he is on to the end, then back from there to the start. */
  private inOrder(here: string | undefined): Unsaid[] {
    const { store, projectId } = this;
    const lines = this.lines.filter((line) => this.mayAsk(nameOf(line)));
    if (lines.length < 2) return lines;
    const beats = scenesOf(store, projectId).flatMap((scene) => beatsOf(store, scene).map(({ id }) => id));
    const places = new Map(beats.map((id, at) => [id, at]));
    const start = places.get(here ?? "") ?? 0;
    const distance = ({ beatId }: Unsaid) => {
      const by = (places.get(beatId) ?? 0) - start;
      return by >= 0 ? by : beats.length - by;
    };
    return lines.sort((a, b) => distance(a) - distance(b));
  }

  private mayAsk(name: string): boolean {
    const last = this.asked.get(name);
    return !last || (last.tries < TRIES && this.isOver(last.id));
  }

  /** Nothing more comes of this job. If its line is still silent, it failed or its sound was deleted. */
  private isOver(id: string): boolean {
    const status = this.store.get("job", id)?.data.status;
    return status !== undefined && status !== "queued" && status !== "running";
  }

  private waiting(): number {
    const jobs = this.store.list("job", this.projectId);
    const open = jobs.filter(({ data }) => data.type === "voice" && (data.status === "queued" || data.status === "running"));
    return new Set([...open.map(({ id }) => id), ...this.sending]).size;
  }

  private lookSoon(): void {
    this.timer = setTimeout(this.look, 0);
  }

  private ask(line: Unsaid): void {
    const name = nameOf(line);
    const tries = (this.asked.get(name)?.tries ?? 0) + 1;
    this.asked.set(name, { id: name, tries: TRIES });
    this.sending.add(name);
    this.last = this.last.then(() => this.send(line, name, tries));
  }

  private async send({ text, voice }: Unsaid, name: string, tries: number): Promise<void> {
    const { store, projectId } = this;
    let id = name;
    try {
      // The same words in the same voice are the same job, on every device. One that is over, today or
      // last week, is followed by the next.
      let failures = 0;
      for (let attempt = 1; ; attempt += 1) {
        id = await jobIdFor({ projectId, text, voice, attempt });
        if (!this.isOver(id)) break;
        if (store.get("job", id)?.data.status !== "succeeded") failures += 1;
        // It stays marked as asked for. Nothing new comes of it, so the next line needs a push.
        if (failures >= TRIES) return this.lookSoon();
      }
      this.asked.set(name, { id, tries });
      this.sending.delete(name);
      this.sending.add(id);
      await store.startJob({ id, type: "voice", projectId, input: { text, voice } });
    } catch (error) {
      // A refusal is final. Anything else is the line to the studio, which comes back.
      if (error instanceof RequestError && error.status < 500) {
        // No job comes of it, so nothing else would move on to the next line.
        this.lookSoon();
        return;
      }
      this.asked.delete(name);
      if (!this.isClosed) this.timer = setTimeout(this.look, RETRY_MS);
    } finally {
      this.sending.delete(id);
      this.sending.delete(name);
    }
  }
}

const nameOf = ({ text, voice }: Unsaid) => `${voice.voiceId}|${voice.speed}|${text}`;
