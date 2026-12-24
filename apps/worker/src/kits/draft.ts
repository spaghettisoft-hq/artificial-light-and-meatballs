import * as z from "zod/mini";
import type { DataOf, PatchOf } from "../../../web/src/protocol/index.ts";

type Brand = DataOf<"brand">;
type Campaign = DataOf<"campaign">;

export const answer = z.object({
  look: z.string(), voice: z.string(), humor: z.string(), serious: z.string(),
  taglines: z.array(z.string()), rating: z.enum(["", "G", "PG", "PG-13", "R"]), swearing: z.enum(["", "none", "bleeped", "free"]), never: z.array(z.string()),
  bannedWords: z.array(z.string()), colors: z.array(z.object({ name: z.string(), hex: z.string() })),
});
export type Answer = z.infer<typeof answer>;

const isSaid = (value: unknown): boolean => (typeof value === "string" ? value.trim() !== "" : Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null);
const lines = (all: readonly string[], most: number): string[] => [...new Set(all.map((one) => one.trim()).filter(Boolean))].slice(0, most);

/** Only what is empty. What the director wrote is never written over, not even a part of it. */
function onlyEmpty<T extends object>(data: Partial<Campaign> | Partial<Brand>, made: T): Partial<T> {
  const known = data as Record<string, unknown>;
  return Object.fromEntries(Object.entries(made).filter(([field, value]) => isSaid(value) && !isSaid(known[field]))) as Partial<T>;
}

/** What he said about how far it goes stays, field by field. */
function toneFor(own: Brand["tone"], { rating, swearing, never }: Answer): Brand["tone"] | undefined {
  const added = onlyEmpty((own ?? {}) as Partial<Brand>, { rating: rating || undefined, swearing: swearing || undefined, never: lines(never, 8) }) as NonNullable<Brand["tone"]>;
  return Object.keys(added).length > 0 ? { ...own, ...added } : undefined;
}

/** What a workspace could say where it says nothing yet. He takes it over or he doesn't. */
export function draftForBrand(brand: Brand, made: Answer, castIds: readonly string[]): Record<string, unknown> {
  const tone = toneFor(brand.tone, made);
  const colors = made.colors.flatMap(({ name, hex }) => (/^#[0-9a-f]{6}$/i.test(hex.trim()) && name.trim() ? [{ name: name.trim(), hex: hex.trim().toUpperCase() }] : [])).slice(0, 5);
  const { look, voice, humor, serious } = made;
  return { ...onlyEmpty(brand, { look: look.trim(), voice: voice.trim(), humor: humor.trim(), serious: serious.trim(), taglines: lines(made.taglines, 3), bannedWords: lines(made.bannedWords, 6), colors, castIds: [...castIds] }), ...(tone && { tone }) };
}

/** What a campaign does differently, by his one sentence. The rest is the workspace's. */
export function draftForCampaign(campaign: Campaign, made: Answer): PatchOf<"campaign"> {
  const tone = toneFor(campaign.tone, made);
  const { look, voice, humor, serious } = made;
  return { ...onlyEmpty(campaign, { look: look.trim(), voice: voice.trim(), humor: humor.trim(), serious: serious.trim(), taglines: lines(made.taglines, 3) }), ...(tone && { tone }) };
}
