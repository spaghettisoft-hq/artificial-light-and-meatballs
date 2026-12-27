import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmWithRetry } from "../process.ts";
import { type Line, type Plan, type Spoken, TooLong, type TtsAdapter, voiceFor } from "../voice/adapter.ts";
import { fromWav } from "../voice/sound.ts";
import type { ProgramAdapter } from "./adapters.ts";
import { Program, ProgramFailed, startOf } from "./program.ts";

/** A voice that runs in a program with a pack of its own. It gets every line whole, with all that was said about how it should sound. */
export class ProgramVoice implements TtsAdapter {
  private readonly program: Program;
  private readonly plan: Plan;

  constructor({ script }: ProgramAdapter, plan: Plan) {
    if (!plan.pack) throw new Error(`This voice needs a pack for ${plan.adapter}, and there is none.`);
    this.plan = plan;
    // The process that this runs in leads a group already, and it ends whenever that one does.
    this.program = new Program("The voice model", startOf(plan.pack, script), { group: false });
  }

  async load(dir: string): Promise<void> {
    await this.program.probe();
    await this.program.load(dir);
  }

  async speak({ consentVerified: _said, voice, ...line }: Line): Promise<Spoken> {
    const folder = await mkdtemp(join(tmpdir(), "alm-voice-"));
    try {
      const own = voiceFor(this.plan.voices, voice);
      const { path, seed } = await this.program.run({ does: "tts", request: { ...line, ...(own && { voice: own }) }, out: join(folder, "line.wav") });
      return { ...fromWav(await readFile(path)), ...(seed !== undefined && { seed }) };
    } catch (error) {
      throw error instanceof ProgramFailed && error.code === "tooLong" ? new TooLong() : error;
    } finally {
      await rmWithRetry(folder, { recursive: true });
    }
  }

  close = (): Promise<void> => this.program.close();
}
