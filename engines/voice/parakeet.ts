import { join } from "node:path";
import { initParakeet } from "@fugood/whisper.node";
import type { SttAdapter } from "./adapter.ts";

/** NVIDIA's Parakeet. It finds out by itself which language it hears. */
export class Parakeet implements SttAdapter {
  private model: Awaited<ReturnType<typeof initParakeet>> | undefined;

  async load(dir: string): Promise<void> {
    this.model = await initParakeet({ filePath: join(dir, "model.bin"), useGpu: true });
  }

  async hear(pcm16k: Uint8Array): Promise<string> {
    if (!this.model) throw new Error("Parakeet isn't loaded.");
    const { result } = await this.model.transcribeData(Uint8Array.from(pcm16k).buffer).promise;
    return result.trim();
  }

  async close(): Promise<void> {
    await this.model?.release();
    this.model = undefined;
  }
}
