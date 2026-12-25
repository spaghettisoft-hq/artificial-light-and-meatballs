import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { SCRATCH_VOICES } from "../../../../engines/voice/voices.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { openSession } from "../agents/session.ts";
import { detail, log } from "../log.ts";
import { heldTo } from "../providers/local.ts";
import type { Session } from "../providers/types.ts";

/** He may play the film or answer the door. After this it closes, and the next sentence waits for a new one. */
const IDLE_MS = 180_000;
/** From here on its memory makes it slower than a new one. */
const MOST_ANSWERS = 80;

type Stack = { session: Promise<Session>; folder: string; idle?: NodeJS.Timeout };

/** Who listens while he goes through the scenes of a film: one conversation for each film, open as long as he does. */
export class Stacks {
  private readonly workDir: string;
  private readonly mostAnswers: number;
  private readonly stacks = new Map<string, Stack>();

  constructor(workDir: string, mostAnswers = MOST_ANSWERS) {
    this.workDir = workDir;
    this.mostAnswers = mostAnswers;
  }

  /** A film may have become private since its listener was opened. That one is outside, so a job that stays here never gets it. */
  private listenerOf(projectId: string): string {
    return heldTo() ? `${projectId}/here` : projectId;
  }

  /** Resolves when it has answered once. From then on it is quick. */
  async open(projectId: string, signal?: AbortSignal): Promise<void> {
    await this.say(projectId, "opening", "They open the first scene and have said nothing yet.", signal);
  }

  /** `about` is what he said, by its id. When he goes on, the same one is asked again with more words. */
  async say(filmId: string, about: string, prompt: string, signal?: AbortSignal): Promise<string> {
    const projectId = this.listenerOf(filmId);
    const stack = await this.stackFor(projectId);
    clearTimeout(stack.idle);
    try {
      return await (await stack.session).ask(about, prompt, signal);
    } finally {
      if (this.stacks.get(projectId) === stack) this.rest(projectId, stack);
    }
  }

  async close(projectId: string): Promise<void> {
    await Promise.all([projectId, `${projectId}/here`].map((listener) => this.dismiss(listener)));
  }

  private async dismiss(projectId: string): Promise<void> {
    const stack = this.stacks.get(projectId);
    if (!stack) return;
    this.stacks.delete(projectId);
    clearTimeout(stack.idle);
    await stack.session.then((session) => session.close()).catch((error: unknown) => log("could not close a listener", { error: detail(error) }));
    await rm(stack.folder, { recursive: true, force: true, maxRetries: 3 });
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.stacks.keys()].map((projectId) => this.dismiss(projectId)));
  }

  private async stackFor(projectId: string): Promise<Stack> {
    const known = this.stacks.get(projectId);
    const session = await known?.session.catch(() => undefined);
    // With an answer on its way it goes on, or that sentence would be lost.
    if (known && session?.isOpen && (session.answers < this.mostAnswers || !session.isIdle)) return known;
    // Two sentences can both find it gone. The first one brings the next.
    if (this.stacks.get(projectId) !== known) return this.stackFor(projectId);
    if (known) void this.dismiss(projectId);
    const folder = join(this.workDir, "stacks", crypto.randomUUID());
    const stack: Stack = { folder, session: this.start(folder) };
    this.stacks.set(projectId, stack);
    return stack;
  }

  private async start(folder: string): Promise<Session> {
    await mkdir(folder, { recursive: true });
    const voices = SCRATCH_VOICES.map(({ name, gender, accent, description }) => `- ${name}: ${gender}, ${accent}. ${description}`);
    return openSession(MODELS.card, { role: page(await readRole("card"), await readRole("kit"), part("The rough voices", voices)), folder });
  }

  private rest(projectId: string, stack: Stack): void {
    clearTimeout(stack.idle);
    stack.idle = setTimeout(() => void this.dismiss(projectId), IDLE_MS);
  }
}
