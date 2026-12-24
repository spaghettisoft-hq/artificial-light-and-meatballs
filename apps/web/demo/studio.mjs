// The small client the demo and the library demo share. Loopback only.
import { createHash, randomUUID } from "node:crypto";

/** Talks to one throwaway studio. */
export function connect(base) {
  if (!["127.0.0.1", "localhost"].includes(new URL(base).hostname)) throw new Error("The demo is for loopback only.");

  async function call(path, body, method = body === undefined ? "GET" : "POST", headers = {}) {
    const raw = body instanceof Uint8Array;
    const response = await fetch(new URL(path, base), {
      method,
      headers: { "X-ALM": "1", ...(!raw && { "Content-Type": "application/json" }), ...headers },
      ...(body !== undefined && { body: raw ? body : JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    return response.json();
  }

  const change = (label, ops) => call("/api/changes", { id: randomUUID(), label, ops });

  /** Stores a small file and returns its asset ID. */
  async function upload(bytes, info) {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const start = await call("/api/uploads", { sha256, bytes: bytes.length, workspace: "studio", ...info });
    if (start.assetId) return start.assetId;
    const done = await call(`/api/uploads/${start.uploadId}`, bytes, "PATCH", { "Upload-Offset": String(start.offset) });
    return done.assetId;
  }

  const studio = async () => (await call("/api/sync?scope=studio")).entities;
  return { call, change, upload, studio };
}
