// Talks to a running studio through its public API, for the scripts here.
import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, readFile } from "node:fs/promises";

const PART = 8 * 1024 * 1024;

export class Studio {
  /** Without a secret, `origin` has to be a throwaway stack that signs in by itself. */
  constructor(origin, { agent = "Import", secret } = {}) {
    this.origin = origin;
    this.agent = agent;
    this.secret = secret;
  }

  /** The running studio that keeps this `session.json`. */
  static async in(sessionFile) {
    const { origin, agent: secret } = JSON.parse(await readFile(sessionFile, "utf8"));
    return new Studio(origin, { secret });
  }

  async call(path, { method = "GET", body, headers = {} } = {}) {
    const raw = body instanceof Uint8Array;
    const response = await fetch(new URL(path, this.origin), {
      method,
      headers: { "X-ALM": "1", "X-ALM-Agent": this.agent, ...(this.secret && { Authorization: `Bearer ${this.secret}` }), ...(body && !raw && { "Content-Type": "application/json" }), ...headers },
      ...(body && { body: raw ? body : JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${(await response.text()).slice(0, 400)}`);
    return response.json();
  }

  change(label, ops) {
    return this.call("/api/changes", { method: "POST", body: { id: randomUUID(), label, ops } });
  }

  async upload(path, { sha256, bytes, name, mime, rights, projectId, origin = "import", workspace = "studio" }) {
    const request = { sha256, bytes, name, mime, rights, origin, workspace, ...(projectId && { projectId }) };
    const start = await this.call("/api/uploads", { method: "POST", body: request });
    if (start.assetId) return start.assetId;
    const file = await open(path);
    try {
      for (let { offset } = start; ; ) {
        const part = Buffer.alloc(Math.min(PART, bytes - offset));
        await file.read(part, 0, part.length, offset);
        const sent = await this.call(`/api/uploads/${start.uploadId}`, { method: "PATCH", body: part, headers: { "Upload-Offset": String(offset) } });
        if (sent.assetId) return sent.assetId;
        offset = sent.offset;
      }
    } finally {
      await file.close();
    }
  }
}

export async function hashOf(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
