import * as z from "zod/mini";
import { author, type box, kinds, type mix, type recipe, type section } from "./kinds";

export type Kind = keyof typeof kinds;

/** Jobs and approvals are written by the server. */
export type EditableKind = Exclude<Kind, "job" | "approval">;

export type DataOf<K extends Kind> = z.infer<(typeof kinds)[K]>;
export type Author = z.infer<typeof author>;
export type Box = z.infer<typeof box>;
export type Section = z.infer<typeof section>;
export type Mix = z.infer<typeof mix>;
export type Recipe = z.infer<typeof recipe>;

export type EntityOf<K extends Kind> = {
  id: string;
  kind: K;
  projectId: string | null;
  rev: number;
  data: DataOf<K>;
  deleted: boolean;
  updatedAt: string;
  updatedBy: Author;
};

/** A union by kind, so checking `entity.kind` narrows `entity.data`. */
export type Entity = { [K in Kind]: EntityOf<K> }[Kind];

type OptionalKeys<T> = { [F in keyof T]-?: undefined extends T[F] ? F : never }[keyof T];

/** A shallow merge. `null` clears an optional field. */
export type PatchOf<K extends Kind> = {
  [F in keyof DataOf<K>]?: F extends OptionalKeys<DataOf<K>>
    ? Exclude<DataOf<K>[F], undefined> | null
    : DataOf<K>[F];
};

const envelope = z.object({
  id: z.string(),
  kind: z.string(),
  projectId: z.nullable(z.string()),
  rev: z.number(),
  data: z.record(z.string(), z.unknown()),
  deleted: z.boolean(),
  updatedAt: z.string(),
  updatedBy: author,
});

export function isKind(value: string): value is Kind {
  return Object.hasOwn(kinds, value);
}

/** Returns null for a kind this version does not know, so a newer server cannot break the app. */
export function parseEntity(value: unknown): Entity | null {
  const outer = envelope.safeParse(value);
  if (!outer.success || !isKind(outer.data.kind)) return null;
  const inner = kinds[outer.data.kind].safeParse(outer.data.data);
  if (!inner.success) return null;
  // The schema was chosen by this kind, which is the pairing the union describes.
  return { ...outer.data, data: inner.data } as Entity;
}

export function parseEntities(values: readonly unknown[]): Entity[] {
  return values.map(parseEntity).filter((entity) => entity !== null);
}
