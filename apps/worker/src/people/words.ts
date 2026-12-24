import * as z from "zod/mini";
import { ffmpeg } from "../../../../engines/tool.ts";
import { SCRATCH_VOICES } from "../../../../engines/voice/voices.ts";
import { characterWords, promptText } from "../../../web/src/cast/prompt.ts";
import { speaks } from "../../../web/src/film/index.ts";
import type { DataOf, PatchOf } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import type { JobContext } from "../job.ts";
import type { Reading } from "../reading.ts";
import type { Person } from "./person.ts";

const words = z.object({
  backstory: z.string(),
  wants: z.string(),
  mood: z.string(),
  relations: z.string(),
  speechStyle: z.string(),
  catchphrases: z.array(z.string()),
  neverSays: z.array(z.string()),
  mannerisms: z.string(),
  heightCm: z.number(),
  outfit: z.object({ name: z.string(), words: z.string() }),
  colors: z.array(z.object({ name: z.string(), hex: z.string(), x: z.number(), y: z.number() })),
  voice: z.string(),
  exactly: z.string(),
});
export type Words = z.infer<typeof words>;

const MINUTES = 4;
const MOST_LINES = 30;

/** Everything about somebody that isn't a picture, from their picture and what is known of them. */
export async function writeWords(ctx: JobContext, shelf: Reading, person: Person, front: string): Promise<Words> {
  const { data } = person;
  const lines = shelf.list("beat").filter((beat) => speaks(beat, person) && beat.data.line.trim()).slice(0, MOST_LINES);
  const others = [...new Set(lines.flatMap(({ projectId }) => shelf.list("character").filter((one) => one.id !== person.id && one.data.likeness !== "blocked" && (one.projectId === null || one.projectId === projectId) && shelf.list("beat", projectId).some((beat) => speaks(beat, one)))))];
  const films = [...new Set(lines.map(({ projectId }) => projectId))].flatMap((id) => shelf.get("project", id)?.data ?? []);
  const prompt = page(
    part("Who they are so far", promptText(characterWords(data))),
    part("What the director already filled in, which stands as it is", KNOWN.flatMap((field) => (isFilled(data[field]) ? `- ${field}: ${[data[field]].flat().join(" / ")}` : []))),
    part("The film they are from", films.map(({ title, idea }) => `“${title}”${idea ? `: ${idea}` : ""}`)),
    part("What they say in it", lines.map(({ data: { line, action } }) => `- ${line}${action ? ` (${action})` : ""}`)),
    part("Who else is in it", others.map((one) => `- ${promptText(characterWords(one.data))}`)),
    part("The voices", SCRATCH_VOICES.map(({ id, gender, accent, description }) => `- ${id}: ${gender}, ${accent}. ${description}`)),
  );
  const check = ({ voice }: Words) => (SCRATCH_VOICES.some(({ id }) => id === voice) ? undefined : `There is no voice called ${voice}. Take one of the ids from the list.`);
  return askFor({ model: MODELS.character, role: await readRole("character"), prompt, images: [front], shape: words, check }, { folder: ctx.folder, signal: ctx.signal, minutes: MINUTES });
}

const KNOWN = ["backstory", "wants", "mood", "relations", "speechStyle", "catchphrases", "neverSays"] as const;

export const isFilled = (value: unknown): boolean => (typeof value === "string" ? value.trim() !== "" : Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null);

/** How finely the picture is looked at, across and down. */
const [ACROSS, DOWN] = [96, 144];
/** How much a color may be off for one that is nearer to the spot. */
const NEARNESS = 260;

/**
 * Reads the colors where the picture has them. A model that looks at a picture points beside what it means and
 * only guesses at the color. So it is the one closest to its guess, and of those the one closest to its spot.
 */
export async function readColors(front: string, spots: Words["colors"], signal: AbortSignal): Promise<NonNullable<DataOf<"character">["colors"]>> {
  const raw = await ffmpeg(["-i", front, "-vf", `scale=${ACROSS}:${DOWN}:flags=area,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "-"], { signal });
  const cells = Array.from({ length: ACROSS * DOWN }, (_, index) => ({ x: ((index % ACROSS) + 0.5) / ACROSS, y: (Math.floor(index / ACROSS) + 0.5) / DOWN, color: [...raw.subarray(index * 3, index * 3 + 3)] }));
  const found = spots.slice(0, 5).flatMap(({ name, hex, x, y }) => {
    const guess = /^#?([0-9a-f]{6})$/i.exec(hex.trim())?.[1];
    if (!name.trim() || !guess) return [];
    const wanted = [0, 2, 4].map((at) => Number.parseInt(guess.slice(at, at + 2), 16));
    const off = (cell: (typeof cells)[number]) => Math.hypot(...cell.color.map((part, index) => part - (wanted[index] ?? 0))) + NEARNESS * Math.hypot(cell.x - x, cell.y - y);
    const best = cells.reduce((one, other) => (off(other) < off(one) ? other : one));
    return [{ name: name.trim(), hex: `#${best.color.map((part) => part.toString(16).padStart(2, "0")).join("")}` }];
  });
  return found.filter(({ name }, index) => found.findIndex((one) => one.name === name) === index);
}

/** What of it goes on their page: only where nothing is yet. What the director wrote is never written over. */
export function newFacts(data: DataOf<"character">, made: Words): PatchOf<"character"> {
  const facts: PatchOf<"character"> = {
    backstory: made.backstory, wants: made.wants, mood: made.mood, relations: made.relations, speechStyle: made.speechStyle,
    catchphrases: unique(made.catchphrases), neverSays: unique(made.neverSays), mannerisms: made.mannerisms, heightCm: Math.round(made.heightCm),
    voice: { engine: "scratch", voiceId: made.voice, speed: 1 },
  };
  const empty = Object.entries(facts).filter(([field, value]) => !isFilled(data[field as keyof typeof data]) && isFilled(value));
  return Object.fromEntries(empty);
}

const unique = (all: readonly string[]): string[] => [...new Set(all.map((one) => one.trim()).filter(Boolean))];
