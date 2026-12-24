import { codex, readLeft } from "../../agents/codex.ts";
import { DRAWN, drawFrame } from "../../agents/draw.ts";
import { probeTool } from "../../agents/probe.ts";
import { noteLeft } from "../../agents/standing.ts";
import type { MakeAdapter } from "../types.ts";

/** Codex, and the drawing tool that comes with it, on the ChatGPT subscription that is signed in on this machine. */
const make: MakeAdapter = ({ id, billing }) => ({
  id,
  unit: billing.unit,
  // It only says what is left to somebody who is signed in, and Settings shows that too.
  probe: (signal, folder) => probeTool(id, { signal, folder }, async (limits) => {
    noteLeft(await readLeft(limits));
    return true;
  }),
  models: { accepts: ["json", "tools", "images"], run: codex },
  draw: async ({ recipe, references }, { until, ...limits }) => ({ path: await drawFrame({ prompt: recipe.prompt, images: references.map(({ path }) => path), until }, limits), ...DRAWN }),
});
export default make;
