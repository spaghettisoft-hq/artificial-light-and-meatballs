import type { ProgramAdapter } from "../adapters.ts";

/** MuseTalk 1.5, on a graphics card. */
export const adapter: ProgramAdapter = { does: ["lipsync"], script: "alm_musetalk.py" };
