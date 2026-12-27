import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { rmWithRetry } from "../process.ts";
import { type Line, type Plan, type Spoken, TooLong, type TtsAdapter, voiceFor } from "../voice/adapter.ts";
import { fromWav } from "../voice/sound.ts";
import type { ProgramAdapter } from "./adapters.ts";
import { Program, ProgramFailed, type Start, startOf } from "./program.ts";

/** A voice that runs in a program with a pack of its own. It gets every line whole, with all that was said about how it should sound. */
export class ProgramVoice implements TtsAdapter {
  private readonly plan: Plan;
  private readonly start: Start;
  private folder = "";
  /** The program with the model in it. One that crashed never comes back, so the next line gets another. */
  private running: { program: Program; ready: Promise<void> } | undefined;

  constructor({ script }: ProgramAdapter, plan: Plan) {
    if (!plan.pack) throw new Error(`This voice needs a pack for ${plan.adapter}, and there is none.`);
    this.plan = plan;
    this.start = startOf(plan.pack, script);
  }

  async load(dir: string): Promise<void> {
    this.folder = dir;
    await this.ready();
  }

  async speak({ consentVerified: _said, voice, ...line }: Line): Promise<Spoken> {
    const program = await this.ready();
    const folder = await mkdtemp(join(program.scratch, "line-"));
    try {
      const own = voiceFor(this.plan.voices, voice);
      const { path, seed } = await program.run({ does: "tts", request: { ...line, ...(own && { voice: own }) }, out: join(folder, "line.wav") });
      return { ...fromWav(await readFile(path)), ...(seed !== undefined && { seed }) };
    } catch (error) {
      throw error instanceof ProgramFailed && error.code === "tooLong" ? new TooLong() : error;
    } finally {
      await rmWithRetry(folder, { recursive: true });
    }
  }

  close = async (): Promise<void> => this.running?.program.close();

  private async ready(): Promise<Program> {
    if (!this.running || this.running.program.isGone) {
      // The process that this runs in leads a group already, and it ends whenever that one does.
      const program = new Program("The voice model", this.start, { group: false });
      this.running = { program, ready: program.probe().then(() => program.load(this.folder)) };
    }
    const { program, ready } = this.running;
    try {
      await ready;
    } catch (error) {
      // One that couldn't load now won't later either.
      await program.close();
      throw error;
    }
    return program;
  }
}
