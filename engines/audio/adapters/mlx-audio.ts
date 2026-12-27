import type { ProgramAdapter } from "../adapters.ts";

/** Every voice that mlx-audio runs on Apple silicon: Chatterbox Turbo, Qwen3-TTS, VoxCPM2 and any other. A new one is one more entry in the catalog. */
export const adapter: ProgramAdapter = { does: ["tts"], script: "alm_mlx_audio.py" };
