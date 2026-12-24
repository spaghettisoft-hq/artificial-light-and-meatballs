import { claude } from "../../agents/claude.ts";
import { OpenClaude } from "../../agents/open-claude.ts";
import { probeTool, runTool } from "../../agents/probe.ts";
import type { MakeAdapter } from "../types.ts";

/**
 * Claude, through the Claude Code the director installed and signed in to. ALM only starts it. It never shows a
 * sign-in of its own and never sees the account.
 */
const make: MakeAdapter = ({ id, billing }) => ({
  id,
  unit: billing.unit,
  probe: (signal, folder) => probeTool(id, { signal, folder }, async (limits) => (await runTool("claude", ["auth", "status"], limits)).code === 0),
  models: {
    accepts: ["json", "tools", "images"],
    run: claude,
    openSession: ({ model, role, folder, tools }) => new OpenClaude(model, role, folder, tools ? { alm: { type: "http", url: tools } } : {}),
  },
});
export default make;
