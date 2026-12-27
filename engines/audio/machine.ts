import { execFile } from "node:child_process";
import { totalmem } from "node:os";
import { promisify } from "node:util";
import type { Machine } from "./manifest.ts";

const GIB = 1024 ** 3;
/** A driver that is broken can take forever to say so. */
const PATIENCE_MS = 3_000;

let known: Promise<Machine> | undefined;

/** What this computer has for a model. It is asked once, because none of it changes while ALM runs. */
export const thisMachine = (): Promise<Machine> => (known ??= look());

async function look(): Promise<Machine> {
  // A little of it is always kept for the system, and a computer sold with 16 GB should count as one.
  const ramGb = Math.round(totalmem() / GIB);
  if (process.platform === "darwin") return { isApple: process.arch === "arm64", ramGb };
  return { isApple: false, ramGb, vramGb: await videoMemory() };
}

/** The memory of the largest graphics card by NVIDIA. The models that need one need CUDA. */
async function videoMemory(): Promise<number | undefined> {
  try {
    const { stdout } = await promisify(execFile)("nvidia-smi", ["--query-gpu=memory.total", "--format=csv,noheader,nounits"], { timeout: PATIENCE_MS, windowsHide: true });
    return readVideoMemory(stdout);
  } catch {
    return undefined;
  }
}

/** One line for each card, in megabytes. */
export function readVideoMemory(list: string): number | undefined {
  const sizes = list.split("\n").map((line) => Number.parseInt(line, 10)).filter((size) => size > 0);
  return sizes.length > 0 ? Math.round(Math.max(...sizes) / 1024) : undefined;
}
