import { copyFile, mkdtemp, readFile, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join } from "node:path";
import * as z from "zod/mini";
import { detail, log } from "../log.ts";
import type { Made } from "../providers/provider.ts";
import type { DrawLimits, Drawing } from "../providers/types.ts";
import { askAntigravity } from "./antigravity.ts";
import { startChild } from "./child.ts";
import { checkLeft, type Left, Nothing } from "./draw.ts";
import { MODELS } from "./models.ts";
import { onSheets } from "./sheets.ts";
import { note, noteLeft } from "./standing.ts";
import { asAgentError, troubleFrom } from "./trouble.ts";

const { provider: ID } = MODELS.drawingGemini;
const TOOL = "generate_image";
/** The most pictures its tool takes along. With more it refuses, and then the model leaves some out. */
export const MOST_PICTURES = 3;

const ROLE = `You hand words to your image tool. Use ${TOOL} exactly once. Its Prompt is everything below the line WORDS, copied word for word, with nothing changed, left out, shortened, translated or added. Its ImagePaths are the files below the line FILES, all of them and in that order. When it says "none" there, leave ImagePaths out. Its AspectRatio is what stands behind ASPECT. Then answer with the full path of the saved picture and nothing else. If the tool gives you no picture, answer with what it said.`;

const TYPES: Readonly<Record<string, string>> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };

/**
 * One picture from Gemini, through Antigravity. A model stands between ALM and the image tool, so ALM reads afterwards
 * what the tool was really told, and takes no picture that was made from anything else.
 */
export async function drawWithGemini({ prompt, images, aspect }: Drawing, { folder, signal, until }: DrawLimits): Promise<Made> {
  checkLeft(ID, await leftOfGemini({ folder, signal }).catch((error: unknown) => {
    signal.throwIfAborted();
    // Whoever isn't signed in has to hear that, and not that there is no room.
    const trouble = asAgentError(error, ID);
    if (trouble.trouble === "signIn") throw trouble;
    return undefined;
  }), until);
  // Several are drawn at once in the folder of one job.
  const own = await mkdtemp(join(folder, "gemini-"));
  const { files, words } = await onSheets(images, MOST_PICTURES, { folder: own, signal });
  const whole = [words, prompt].filter(Boolean).join("\n\n");
  const shape = nearest(aspect);
  const { answer, conversation } = await askAntigravity(
    // Paid credits would be used without asking once the subscription is used up.
    { model: MODELS.drawingGemini, role: ROLE, prompt: `FILES\n${files.join("\n") || "none"}\nASPECT ${shape}\nWORDS\n${whole}`, own: [TOOL], settings: { useG1Credits: false }, isPatient: true },
    { folder: own, signal },
  );
  const saved = await pictureOf(conversation, answer.trim().replace(/^[`"']+|[`"']+$/g, ""));
  const mime = saved && TYPES[extname(saved).toLowerCase()];
  if (!saved || !mime) {
    log("nothing was drawn", { by: ID, said: answer.slice(0, 300) });
    const why = troubleFrom(ID, answer);
    throw why.trouble === "limit" ? why : new Nothing();
  }
  const path = join(own, `drawing${extname(saved)}`);
  const told = await toldIn(dirname(saved));
  await copyFile(saved, path).catch(() => {
    throw new Nothing();
  });
  // It keeps a copy of everything it draws. ALM has this one.
  await rm(saved, { force: true });
  if (told && (told.prompt.trim() !== whole.trim() || told.files.join("\n") !== files.join("\n") || told.shape !== shape)) {
    log("a drawing was made from something else", { by: ID, words: told.prompt.length, wanted: whole.length, files: told.files.length, wantedFiles: files.length, shape: told.shape, wantedShape: shape });
    throw new Nothing("Gemini didn’t draw what it was asked for. Try it again.");
  }
  note(ID);
  return { path, mime, rights: "cleared", rightsNote: "Drawn with Gemini’s image tool, on the director’s subscription." };
}

/**
 * Where the picture of a run really is, or nothing when the path leads to anything else. Antigravity gives each run a
 * folder with a name that it makes up when the run begins, so whatever is in that one was made by this run. A link
 * counts as what it leads to.
 */
async function pictureOf(conversation: string, named: string): Promise<string | undefined> {
  if (!conversation || !isAbsolute(named)) return undefined;
  const path = await realpath(named).catch(() => undefined);
  if (!path || basename(dirname(path)) !== conversation) return undefined;
  return (await stat(path)).isFile() ? path : undefined;
}

/** The shapes its tool knows. */
const SHAPES = ["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"] as const;

const ratioOf = (shape: string): number => {
  const [, width, height] = /(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)/.exec(shape) ?? [];
  return Number(width) / Number(height);
};

/** The one that is most like the shape that is wanted, which can have words behind it, such as "2:3, upright". */
export function nearest(aspect: string): (typeof SHAPES)[number] {
  const wanted = Math.log(ratioOf(aspect));
  if (!Number.isFinite(wanted)) return "16:9";
  return SHAPES.reduce((best, one) => (Math.abs(Math.log(ratioOf(one)) - wanted) < Math.abs(Math.log(ratioOf(best)) - wanted) ? one : best));
}

const step = z.object({ tool_calls: z.optional(z.array(z.object({ name: z.string(), args: z.record(z.string(), z.unknown()) }))) });

/**
 * What the image tool was told last, from what Antigravity wrote down about the run. Nothing when there is nothing to
 * read, as after an update that keeps it elsewhere. Then the picture counts, because the tool was asked in the same words.
 */
async function toldIn(run: string): Promise<{ prompt: string; files: string[]; shape: string } | undefined> {
  try {
    const lines = (await readFile(join(run, ".system_generated/logs/transcript_full.jsonl"), "utf8")).split("\n").filter(Boolean);
    const args = lines.flatMap((line) => step.parse(JSON.parse(line)).tool_calls ?? []).findLast(({ name }) => name === TOOL)?.args;
    if (!args) throw new Error("The run has no call of the image tool.");
    const files = plain(args.ImagePaths);
    return { prompt: String(plain(args.Prompt) ?? ""), files: Array.isArray(files) ? files.map(String) : [], shape: String(plain(args.AspectRatio) ?? "") };
  } catch (error) {
    log("nobody can say what Gemini's image tool was told", { error: detail(error) });
    return undefined;
  }
}

/** Each argument is written down as JSON inside of JSON. */
function plain(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

const MINUTES: Readonly<Record<string, number>> = { "5h": 300, weekly: 10_080 };
const usage = z.object({
  command: z.object({
    name: z.literal("usage"),
    data: z.object({ groups: z.array(z.object({ buckets: z.array(z.object({ id: z.string(), window: z.optional(z.string()), remaining_fraction: z.optional(z.number()), reset_time: z.optional(z.string()) })) })) }),
  }),
});

/** What is left of the subscription, as Antigravity says it. Asking uses none of it. */
export async function leftOfGemini({ folder, signal }: { folder: string; signal: AbortSignal }): Promise<Left | undefined> {
  await using child = startChild({ command: "agy", args: ["--output-format", "json", "-p", "/usage"], folder, signal });
  child.endInput();
  for await (const line of child.lines) {
    const read = usage.safeParse(line);
    if (!read.success) continue;
    // The other models it offers have a limit of their own.
    const buckets = read.data.command.data.groups.flatMap(({ buckets }) => buckets).filter(({ id }) => id.startsWith("gemini-"));
    // Room in the next hours says nothing about the week.
    if (!buckets.some(({ window }) => window === "weekly")) return undefined;
    return {
      windows: buckets.map(({ window, remaining_fraction: left, reset_time: resets }) => ({
        // One that doesn't say counts as used up.
        usedPercent: Math.round((1 - (left ?? 0)) * 1_000) / 10,
        // A window that nobody has used has no end yet.
        resetsAt: resets && Date.parse(resets) > 0 ? new Date(resets).toISOString() : null,
        minutes: MINUTES[window ?? ""] ?? null,
      })),
    };
  }
  throw troubleFrom(ID, (await child.closed).said);
}

/** Asks what is left, for Settings. */
export async function lookAtGemini(limits: { folder: string; signal: AbortSignal }): Promise<void> {
  const left = await leftOfGemini(limits);
  if (left) noteLeft(ID, left.windows);
}
