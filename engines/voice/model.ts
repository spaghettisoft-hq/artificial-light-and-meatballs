import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { appPaths } from "../paths.ts";
import { renameWithRetry, rmWithRetry } from "../process.ts";

type Model = {
  /** Its folder in `modelFolder()`. */
  name: string;
  /** Where its files are, at one commit for good. */
  source: string;
  /** Every file it needs, with its SHA-256. A model never changes by itself. */
  files: Readonly<Record<string, string>>;
};

/** Kokoro 82M, Apache 2.0. It speaks. */
export const KOKORO: Model = {
  name: "kokoro-82m-v1.0",
  source: "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231",
  files: {
    "config.json": "df34b4f930b23447cd4dc410fabfb42eb3f24e803e6c3f97d618fb359380a36f",
    "tokenizer.json": "77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34",
    "tokenizer_config.json": "be1cb066d6ef6b074b3f15e6a6dd21ac88ff3cdaedf325f0aaed686c70f75d20",
    // Full precision. The smaller ones were slower on Apple silicon.
    "onnx/model.onnx": "8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb",
  },
};

/** Parakeet TDT 0.6B v3 by NVIDIA, CC BY 4.0, converted by ggml-org. It listens. */
export const PARAKEET: Model = {
  name: "parakeet-tdt-0.6b-v3",
  source: "https://huggingface.co/ggml-org/parakeet-GGUF/resolve/35156454d1a39de06863303dd209fd2bed6ee079",
  files: { "ggml-parakeet-tdt-0.6b-v3-q8_0.bin": "4d64e9e96c2792186d072fde0034df0ad670cf680a2f53069052ead827fd600e" },
};

export function modelFolder(): string {
  const { env, platform } = process;
  const { models } = appPaths({ env, platform, home: homedir() });
  // Until M2 they were here on a Mac too. Nobody should have to download a gigabyte again.
  const before = join(homedir(), ".local/share/spaghettisoft/alm/models");
  return platform === "darwin" && !env.ALM_MODEL_DIR && !existsSync(models) && existsSync(before) ? before : models;
}

/** Whether all of a model is here, so loading it downloads nothing. */
export async function isInstalled({ name: model, files }: Model, folder = modelFolder()): Promise<boolean> {
  for (const [name, wanted] of Object.entries(files)) if ((await checksum(join(folder, model, name))) !== wanted) return false;
  return true;
}

/** Makes sure a model's files are here and whole, and downloads the ones that are not. Returns their folder. */
export async function ensureModel({ name: model, source, files }: Model, folder = modelFolder()): Promise<string> {
  for (const [name, wanted] of Object.entries(files)) {
    const path = join(folder, model, name);
    if ((await checksum(path)) === wanted) continue;
    await mkdir(dirname(path), { recursive: true });
    const partial = `${path}.${process.pid}.part`;
    try {
      const response = await fetch(`${source}/${name}`);
      if (!response.ok || !response.body) throw new Error(`The model ${model} didn't download (${response.status}).`);
      await pipeline(Readable.fromWeb(response.body as ReadableStream), createWriteStream(partial));
      if ((await checksum(partial)) !== wanted) throw new Error(`The model file ${name} isn't the pinned one.`);
      await renameWithRetry(partial, path);
    } finally {
      await rmWithRetry(partial);
    }
  }
  return join(folder, model);
}

async function checksum(path: string): Promise<string | undefined> {
  const hash = createHash("sha256");
  try {
    await pipeline(createReadStream(path), hash);
    return hash.digest("hex");
  } catch {
    return undefined;
  }
}
