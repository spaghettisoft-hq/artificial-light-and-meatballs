import { createHash } from "node:crypto";
import type { ModelEntry, OutputRights, ToolFile } from "../tools/catalog.ts";

/** What made a sound or a clip. It goes with the job that asked for it, so that anybody can tell later, and make the same again. */
export type Provenance = {
  modelId: string;
  /** One checksum over the version and those of every file, so two of the same name are never taken for each other. */
  modelHash: string;
  adapter: string;
  /** Only when the model said which one it used. */
  seed?: number;
  /** What the model lets anybody do with it. */
  rights: OutputRights;
  durationMs: number;
};
/** What is known about a model before it has made anything. */
export type Maker = Pick<Provenance, "modelId" | "modelHash" | "adapter" | "rights">;

const checksumOf = (file: ToolFile): string => file.sha256 ?? ("file" in file ? file.file : "");

export function makerOf({ id, version, adapter, files, outputRights = "unknown" }: ModelEntry): Maker {
  const hash = createHash("sha256").update(JSON.stringify([id, version, adapter, ...files.map(checksumOf)]));
  return { modelId: id, modelHash: hash.digest("hex"), adapter, rights: outputRights };
}
