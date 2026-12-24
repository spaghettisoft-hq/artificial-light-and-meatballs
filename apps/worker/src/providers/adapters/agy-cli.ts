import { antigravity } from "../../agents/antigravity.ts";
import { probeTool, runTool } from "../../agents/probe.ts";
import type { MakeAdapter } from "../types.ts";

/** Gemini, through Antigravity's command line tool. It can't be shown pictures. */
const make: MakeAdapter = ({ id, billing }) => ({
  id,
  unit: billing.unit,
  // It has no word for being signed in, and only lists its models to somebody who is.
  probe: (signal, folder) => probeTool(id, { signal, folder }, async (limits) => /^gemini/m.test((await runTool("agy", ["models"], limits)).said)),
  models: { accepts: ["json", "tools"], run: antigravity },
});
export default make;
