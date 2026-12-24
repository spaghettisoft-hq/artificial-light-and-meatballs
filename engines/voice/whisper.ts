import { join } from "node:path";
import { initWhisper } from "@fugood/whisper.node";
import type { SttAdapter } from "./adapter.ts";
import { onlyWords } from "./words.ts";

/** Any Whisper model in the format of whisper.cpp. */
export class Whisper implements SttAdapter {
  private model: Awaited<ReturnType<typeof initWhisper>> | undefined;

  async load(dir: string): Promise<void> {
    this.model = await initWhisper({ filePath: join(dir, "model.bin"), useGpu: true });
  }

  async hear(pcm16k: Uint8Array): Promise<string> {
    if (!this.model) throw new Error("Whisper isn't loaded.");
    const { result } = await this.model.transcribeData(Uint8Array.from(pcm16k).buffer, { language: "auto" }).promise;
    return onlyWords(result);
  }

  async close(): Promise<void> {
    await this.model?.release();
    this.model = undefined;
  }
}
