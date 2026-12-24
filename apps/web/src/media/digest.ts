import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const CHUNK_BYTES = 4 * 1024 * 1024;

/** SHA-256 of a file of any size, a piece at a time. The browser's own version needs all of it in memory. */
export async function digest(file: Blob, onProgress: (fraction: number) => void = () => undefined): Promise<string> {
  const hash = sha256.create();
  for (let at = 0; at < file.size; at += CHUNK_BYTES) {
    hash.update(new Uint8Array(await file.slice(at, at + CHUNK_BYTES).arrayBuffer()));
    onProgress(Math.min(1, (at + CHUNK_BYTES) / file.size));
  }
  return bytesToHex(hash.digest());
}
