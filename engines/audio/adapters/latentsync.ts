import type { ProgramAdapter } from "../adapters.ts";

/** LatentSync 1.6, on a graphics card. ALM never picks it by itself: its weights are under OpenRAIL++. */
export const adapter: ProgramAdapter = { does: ["lipsync"], script: "alm_latentsync.py" };
