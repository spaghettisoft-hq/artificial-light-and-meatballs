import type { ProgramAdapter } from "../adapters.ts";

/** MOSS-SoundEffect 2, on Apple silicon or a graphics card. */
export const adapter: ProgramAdapter = { does: ["sfx_text"], script: "alm_moss_sfx.py" };
