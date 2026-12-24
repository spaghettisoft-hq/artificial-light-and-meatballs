import { homedir } from "node:os";
import { appPaths } from "../paths.ts";

export const PLATFORMS = ["win-x64", "mac-arm64", "mac-x64", "linux-x64"] as const;
export type Platform = (typeof PLATFORMS)[number];

/** A problem a person can read and act on. */
export class ToolsError extends Error {
  override name = "ToolsError";
}

/** What this computer is to the catalog. On any other one, only what runs everywhere is there. */
export function thisPlatform(): Platform | undefined {
  const system = ({ win32: "win", darwin: "mac", linux: "linux" } as Partial<Record<NodeJS.Platform, string>>)[process.platform];
  return PLATFORMS.find((one) => one === `${system}-${process.arch}`);
}

/** Where everything in the catalog goes. */
export function toolsFolder(): string {
  const { env, platform } = process;
  return appPaths({ env, platform, home: homedir() }).tools;
}
