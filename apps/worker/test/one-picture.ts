import { join } from "node:path";
import { renderFx } from "../../../engines/postfx/runner.ts";
import { ffmpeg } from "../../../engines/tool.ts";

/** One small picture with one effect on it, and whether a graphics card drew that. */
export async function onePicture(folder: string): Promise<{ path: string; isGpu: boolean }> {
  const path = join(folder, "plain.png");
  await ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=64x64", "-frames:v", "1", path]);
  const nodes = [{ id: "take", type: "source" as const, assetId: "plain" }, { id: "edge", type: "vignette" as const, input: "take", amount: 0.5 }];
  const made = await renderFx({ stack: { nodes, output: "edge" }, files: new Map([["plain", { path, mime: "image/png" }]]) }, { folder });
  if (made.type !== "made") throw new Error("There is no logo in it.");
  return { path: made.path, isGpu: !made.usedCpuFallback };
}
