import type { Entity } from "../src/protocol";

export function connect(base: string): {
  change: (label: string, ops: readonly object[]) => Promise<unknown>;
  upload: (bytes: Uint8Array, info: object) => Promise<string>;
  studio: () => Promise<Entity[]>;
};
