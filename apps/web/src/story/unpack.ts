/** What a document says is wrong with it, in words for the director. */
export class DocumentError extends Error {
  override readonly name = "DocumentError";
}

export type Bytes = Uint8Array<ArrayBuffer>;

/**
 * Unpacks parts of one document, up to `most` bytes in all. A few kilobytes can be made to unpack to more than a
 * computer has room for, so it counts what comes out and never goes by what the file says about itself.
 */
export class Unpacker {
  private left: number;

  constructor(most: number) {
    this.left = most;
  }

  /** Counts bytes that weren't packed too. */
  take(count: number): void {
    this.left -= count;
    if (this.left < 0) throw new DocumentError("It is too large for ALM to read.");
  }

  /** The browser does the work, and nothing leaves this computer. */
  async inflate(packed: Bytes, format: "deflate" | "deflate-raw"): Promise<Bytes> {
    const { readable, writable } = new DecompressionStream(format);
    const writer = writable.getWriter();
    // The same trouble comes out of the other end, and is told there.
    void writer.write(packed).then(() => writer.close()).catch(() => undefined);
    const reader = readable.getReader();
    const parts: Uint8Array[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return joinBytes(parts);
      try {
        this.take(value.length);
      } catch (error) {
        void reader.cancel().catch(() => undefined);
        throw error;
      }
      parts.push(value);
    }
  }
}

export function joinBytes(parts: readonly Uint8Array[]): Bytes {
  const all = new Uint8Array(parts.reduce((sum, { length }) => sum + length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
