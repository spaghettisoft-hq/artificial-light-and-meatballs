import { codex } from "../../agents/codex.ts";
import { drawWithChatGPT, lookAtChatGPT } from "../../agents/draw-chatgpt.ts";
import { probeTool } from "../../agents/probe.ts";
import type { MakeAdapter } from "../types.ts";

/** Codex, and the drawing tool that comes with it, on the ChatGPT subscription that is signed in on this machine. */
const make: MakeAdapter = ({ id, billing }) => ({
  id,
  unit: billing.unit,
  // It only says what is left to somebody who is signed in, and Settings shows that too.
  probe: (signal, folder) => probeTool(id, { signal, folder }, async (limits) => {
    await lookAtChatGPT(limits);
    return true;
  }),
  models: { accepts: ["json", "tools", "images"], run: codex },
  draw: ({ recipe, references }, limits) => drawWithChatGPT({ prompt: recipe.prompt, images: references.map(({ path }) => path), aspect: String(recipe.params.aspect_ratio ?? "16:9") }, limits),
});
export default make;
