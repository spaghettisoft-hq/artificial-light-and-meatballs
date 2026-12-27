import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { constants, copyFile, open, stat } from "node:fs/promises";
import { basename } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import * as z from "zod/mini";
import type { FileCache } from "../../../engines/cache.ts";
import type { DataOf } from "../../web/src/protocol/index.ts";
import { type Hold, type Http, Refused } from "./http.ts";

const PART_BYTES = 8 * 1024 * 1024;

const uploadState = z.object({
  uploadId: z.optional(z.string()),
  offset: z.optional(z.number()),
  assetId: z.optional(z.string()),
  sha256: z.optional(z.string()),
});

const EXTENSIONS: Readonly<Record<string, string>> = {
  "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm", "audio/mp4": ".m4a", "audio/wav": ".wav", "audio/mpeg": ".mp3",
  "image/png": ".png", "image/jpeg": ".jpg", "image/webp": ".webp", "image/heic": ".heic",
};

type AssetData = DataOf<"asset">;
type Stored = { sha256: string; assetId?: string | undefined };

const nameOf = (sha256: string, mime: string): string => sha256 + (EXTENSIONS[mime] ?? ".bin");

type Common = { mime: string; workspace: AssetData["workspace"]; projectId: string | null };
export type NewAsset = Common & Partial<Pick<AssetData, "rights" | "origin" | "madeFrom" | "silentOnly">> & { name: string };

/** Moves files between here and the API's media store. */
export class Files {
  private readonly http: Http;
  private readonly cache: FileCache;

  constructor(http: Http, cache: FileCache) {
    this.http = http;
    this.cache = cache;
  }

  /** The file with this hash. The second time it comes from disk. */
  download(sha256: string, mime: string, signal?: AbortSignal): Promise<string> {
    return this.cache.get(nameOf(sha256, mime), (path) => this.fetch(sha256, path, {}, signal));
  }

  /** Lets go of a file on this disk that isn't what its name says any more. */
  forget(sha256: string): Promise<void> {
    return this.cache.drop(sha256);
  }

  /**
   * A silent-only original. It goes to a folder that is about to be deleted, never to the cache. A copy
   * from before it was silent-only goes now.
   */
  async downloadPrivate(sha256: string, path: string, lease: string, signal?: AbortSignal): Promise<void> {
    await this.cache.drop(sha256);
    await this.fetch(sha256, path, { "x-alm-lease": lease }, signal);
  }

  /** Stores a file as an asset of its own and returns the asset's id. */
  async upload(path: string, { projectId, ...facts }: NewAsset, hold: Hold = {}): Promise<string> {
    const { assetId, sha256 } = await this.send(path, { ...facts, ...(projectId && { projectId }) }, hold);
    // Its derive job comes next, so save that a download. On this disk a copy is instant.
    await this.cache.get(nameOf(sha256, facts.mime), (copy) => copyFile(path, copy, constants.COPYFILE_FICLONE));
    if (!assetId) throw new Error("ALM stored a file without giving it an asset.");
    return assetId;
  }

  /**
   * Stores a poster, proxy or other copy of an asset, and returns the copy's hash. `silentOnly` says how the
   * copy was made, so the API can refuse one from before the clip turned silent.
   */
  async uploadCopy(path: string, assetId: string, { projectId, ...facts }: Common & { silentOnly: boolean }, hold: Hold = {}): Promise<string> {
    const request = { name: basename(path), ...facts, ...(projectId && { projectId }), derivedFrom: assetId };
    return (await this.send(path, request, hold)).sha256;
  }

  private async fetch(sha256: string, path: string, headers: Record<string, string>, signal?: AbortSignal): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.fetchOnce(sha256, path, headers, signal);
      } catch (error) {
        // A connection can drop halfway through a file. A refusal is an answer.
        if (signal?.aborted || error instanceof Refused || attempt === 3) throw error;
      }
    }
  }

  private async fetchOnce(sha256: string, path: string, headers: Record<string, string>, signal?: AbortSignal): Promise<void> {
    const response = await this.http.send(`/media/${sha256}`, { headers, signal, timeoutMs: 1_800_000 });
    if (!response.body) throw new Error("ALM sent an empty file.");
    const hash = createHash("sha256");
    const check = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body as ReadableStream), check, createWriteStream(path), signal ? { signal } : {});
    if (hash.digest("hex") !== sha256) throw new Error("A file changed on its way here.");
  }

  private async send(path: string, facts: Record<string, unknown>, { signal, confirm }: Hold, attempt = 1): Promise<Stored> {
    const hash = createHash("sha256");
    await pipeline(createReadStream(path), hash);
    const sha256 = hash.digest("hex");
    const { size: bytes } = await stat(path);
    const json = { sha256, bytes, ...facts };
    let state = await this.http.json(uploadState, "/api/uploads", { method: "POST", json, signal, confirm });
    const { uploadId } = state;
    if (!uploadId) return { sha256, assetId: state.assetId };

    await using file = await open(path);
    let offset = state.offset ?? 0;
    // The last part may have arrived without its answer, so a full upload still sends an empty one.
    do {
      const { buffer, bytesRead } = await file.read(Buffer.allocUnsafeSlow(PART_BYTES), 0, PART_BYTES, offset);
      const body = new Uint8Array(buffer.buffer, 0, bytesRead);
      try {
        const headers = { "upload-offset": String(offset), "content-type": "application/octet-stream" };
        state = await this.http.json(uploadState, `/api/uploads/${uploadId}`, { method: "PATCH", body, headers, signal, confirm });
        offset = state.offset ?? bytes;
      } catch (error) {
        const place = error instanceof Refused ? uploadState.safeParse(error.body).data?.offset : undefined;
        if (place !== undefined) offset = place;
        // A part whose answer was lost can finish the upload. Starting over finds the result.
        else if (error instanceof Refused && error.status === 404 && attempt < 3) return this.send(path, facts, { signal, confirm }, attempt + 1);
        else throw error;
      }
    } while (!state.assetId && !state.sha256);
    return { sha256, assetId: state.assetId };
  }
}
