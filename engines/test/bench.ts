import { createHash } from "node:crypto";
import { join } from "node:path";
import { after } from "node:test";
import { type AssetData, filmFromCut } from "../../apps/web/src/film/index.ts";
import type { DataOf, Entity, EntityOf, Kind, Section } from "../../apps/web/src/protocol/index.ts";
import { FileCache } from "../cache.ts";
import { type RenderRequest, type RenderResult, renderFilm } from "../cut/render.ts";
import type { Look } from "../cut/section.ts";
import { Stage } from "../cut/stage.ts";
import { ffmpeg } from "../tool.ts";

/** One hash for each decoded frame. */
export async function frameHashes(path: string): Promise<string[]> {
  const out = await ffmpeg(["-i", path, "-map", "0:v:0", "-fps_mode", "passthrough", "-f", "framemd5", "-"]);
  return out.toString().split("\n").filter((line) => line && !line.startsWith("#")).map((line) => line.split(",").at(-1)?.trim() ?? "");
}

export async function decodeSound(path: string): Promise<Float32Array> {
  const raw = await ffmpeg(["-i", path, "-map", "0:a:0", "-ac", "2", "-ar", "48000", "-f", "f32le", "-"]);
  return new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
}

export function entity<K extends Kind>(kind: K, id: string, data: DataOf<K>): EntityOf<K> {
  return { id, kind, projectId: kind === "project" ? null : "project", rev: 1, data, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: { type: "system", name: "test" } };
}

export function asset(id: string, facts: Partial<AssetData> & Pick<AssetData, "media" | "mime">): EntityOf<"asset"> {
  return entity("asset", id, {
    sha256: createHash("sha256").update(id).digest("hex"), name: id, bytes: 1, rights: "cleared", origin: "upload",
    silentOnly: false, workspace: "studio", tags: [], derived: {}, ...facts,
  });
}

export const QUIET_MIX: DataOf<"cut">["mix"] = { tracks: [], scores: [], duckDb: -10, targetLufs: -16 };

export function cutOf(sections: Section[], extra: Partial<DataOf<"cut">> = {}): EntityOf<"cut"> {
  return entity("cut", "cut", {
    name: "Test", number: 1, status: "draft", sections, mix: QUIET_MIX, format: { width: 640, height: 360, fps: 24 }, basis: {}, ...extra,
  });
}

export const SMALL: Look = { width: 640, height: 360, fps: 24, quality: "review" };

/** Renders cuts with one browser and one cache, the way the worker does. */
export function bench(folder: string, files: Record<string, string>) {
  const stage = new Stage();
  after(() => stage[Symbol.asyncDispose]());
  const sections = new FileCache(join(folder, "sections"));
  let count = 0;
  return async (cut: EntityOf<"cut">, assets: Entity[], request: Partial<RenderRequest> = {}): Promise<RenderResult & { path: string; seconds: number }> => {
    const path = join(folder, `render-${count++}.mp4`);
    const started = performance.now();
    const film = filmFromCut(cut, [cut, ...assets]);
    const result = await renderFilm({ film, look: SMALL, targetLufs: cut.data.mix.targetLufs, ...request }, path, {
      stage, sections, workFolder: folder,
      fetch: async (id) => ({ path: files[id] ?? "", mime: assets.find((one): one is EntityOf<"asset"> => one.id === id && one.kind === "asset")?.data.mime ?? "" }),
    });
    return { ...result, path, seconds: (performance.now() - started) / 1000 };
  };
}
