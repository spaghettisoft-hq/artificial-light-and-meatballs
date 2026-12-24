import type { EntityOf, Kind } from "../protocol";

/** Only what it takes to look things up. A `Store` fits, and so does what the worker reads a film with. */
export type Reader = {
  get<K extends Kind>(kind: K, id: string | null | undefined): EntityOf<K> | undefined;
  list<K extends Kind>(kind: K, projectId?: string | null): EntityOf<K>[];
};
