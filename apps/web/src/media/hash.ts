export type HashReply = { fraction: number } | { sha256: string } | { failed: true };

/** Reads and hashes a file away from the page, so a gigabyte of footage never costs a frame. */
export async function hashFile(file: Blob, onProgress: (fraction: number) => void): Promise<string> {
  if (typeof Worker !== "undefined") {
    const sha256 = await hashInWorker(file, onProgress);
    if (sha256) return sha256;
  }
  return (await import("./digest")).digest(file, onProgress);
}

/** Null when the worker could not do it. Reading the file here instead says why, or just works. */
async function hashInWorker(file: Blob, onProgress: (fraction: number) => void): Promise<string | null> {
  const worker = new Worker(new URL("./hash.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise((resolve) => {
      worker.onerror = () => resolve(null);
      worker.onmessage = ({ data }: MessageEvent<HashReply>) => {
        if ("sha256" in data) resolve(data.sha256);
        else if ("fraction" in data) onProgress(data.fraction);
        else resolve(null);
      };
      worker.postMessage(file);
    });
  } finally {
    worker.terminate();
  }
}
