import type { ProgramAdapter } from "../adapters.ts";

/** ACE-Step 1.5, on Apple silicon or a graphics card. */
export const adapter: ProgramAdapter = { does: ["music"], script: "alm_ace_step.py" };
