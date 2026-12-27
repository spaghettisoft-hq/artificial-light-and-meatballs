import { antigravity } from "../../agents/antigravity.ts";
import { drawWithGemini, lookAtGemini } from "../../agents/draw-gemini.ts";
import { probeTool, runTool } from "../../agents/probe.ts";
import { detail, log } from "../../log.ts";
import type { MakeAdapter } from "../types.ts";

/** Gemini, through Antigravity's command line tool, and the image tool that comes with it. As a writer it can't be shown pictures. */
const make: MakeAdapter = ({ id, billing }) => ({
  id,
  unit: billing.unit,
  // It has no word for being signed in, and only lists its models to somebody who is.
  probe: (signal, folder) => probeTool(id, { signal, folder }, async (limits) => {
    if (!/^gemini/m.test((await runTool("agy", ["models"], limits)).said)) return false;
    // An older one may not say what is left. It can write all the same.
    await lookAtGemini(limits).catch((error: unknown) => signal.aborted || log("could not see what is left of Gemini", { error: detail(error) }));
    return true;
  }),
  models: { accepts: ["json", "tools"], run: antigravity },
  draw: ({ recipe, references }, limits) => drawWithGemini({ prompt: recipe.prompt, images: references.map(({ path }) => path), aspect: String(recipe.params.aspect_ratio ?? "16:9") }, limits),
});
export default make;
