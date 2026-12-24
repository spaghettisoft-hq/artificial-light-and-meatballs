import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { type Layout, type Meme, nameOf, needsClip, needsPicture, type Picture, readMeme, slotsOf, wordsOf, writeMeme } from "../../../web/src/memes/meme.ts";
import type { Moment } from "../../../web/src/memes/moments.ts";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { AgentError, type Model } from "../agents/types.ts";
import { timecode } from "../crew/timing.ts";
import { type JobContext, JobError } from "../job.ts";
import type { Snapshot } from "../snapshot.ts";
import { WRITERS } from "../writers/cast.ts";
import { lookAt, momentsIn, numberedSheet, type Seen } from "./see.ts";

type Asset = EntityOf<"asset">;

/** One angle and one layout for each writer, so no two options can come out alike. */
type Part = { model: Model; angle: "situation" | "dialogue" | "wrong"; layouts: { clip: Layout; image: Layout; words: Layout } };
const PARTS: readonly Part[] = [
  { model: MODELS.memeSituation, angle: "situation", layouts: { clip: "bar", image: "bar", words: "poster" } },
  { model: MODELS.memeDialogue, angle: "dialogue", layouts: { clip: "line", image: "line", words: "note" } },
  { model: MODELS.memeWrong, angle: "wrong", layouts: { clip: "over", image: "over", words: "sign" } },
];
/** The next round swaps one in, so it looks like another round. */
const LATER: Partial<Record<Part["angle"], Partial<Part["layouts"]>>> = { situation: { clip: "open", image: "over" }, wrong: { image: "bar" } };

const aboutRoom = (layout: Layout): string => `${ROOM[layout].says} At most ${ROOM[layout].most} letters in each.`;

/** What each place on the picture is for, and the most letters it can hold and still be read at a glance. */
const ROOM: Record<Layout, { says: string; most: number }> = {
  bar: { says: "`caption` is black type on white above the picture. A setup that the picture pays off. `second` stays empty.", most: 100 },
  over: { says: "`caption` is huge type across the top and `second` is huge type across the bottom. The bottom one is the turn. Leave `second` empty if one line is enough.", most: 38 },
  line: { says: "`caption` is a subtitle at the bottom: one line somebody in the picture is saying out loud, or saying in their head. `second` stays empty.", most: 64 },
  open: { says: "`caption` stands alone on black for two seconds, and then we cut to the clip, which is the punchline. `second` stays empty.", most: 64 },
  poster: { says: "`caption` is enormous type filling a poster. There is no picture. `second` stays empty.", most: 48 },
  note: { says: "`caption` is small, polite type in the middle of an empty page. There is no picture. The calm is the joke. `second` stays empty.", most: 130 },
  sign: { says: "`caption` is the heading on a printed notice, one or two words. `second` is the notice itself. There is no picture.", most: 90 },
};

const answer = z.object({
  seen: z.string(),
  drafts: z.array(z.string()).check(z.minLength(6)),
  picture: z.number(),
  caption: z.string(),
  second: z.string(),
  from: z.number(),
  to: z.number(),
});
type Answer = z.infer<typeof answer>;

const MINUTES = 1.5;
const LONGEST_SECONDS = 12;
const FROM_LIBRARY = 8;

type Source = { asset?: Asset; choices: Asset[] };

/** Three writers, each with an angle and a layout of their own. Each option is in the room as soon as it is written. */
export async function writeMemes(ctx: JobContext, now: Snapshot, { assetId, wish }: { assetId?: string | undefined; wish: string }): Promise<string> {
  const source = assetId ? { asset: await prepared(ctx, now, assetId), choices: [] } : { choices: chooseFrom(now, wish) };
  const fps = now.project.data.fps;
  ctx.progress(0.1, assetId ? "Looking at it" : "Going through the library");
  const seen = await see(ctx, source, fps);
  const cuts = now.list("cut");
  const isLater = Math.floor(cuts.length / PARTS.length) % 2 === 1;
  const first = Math.max(0, ...cuts.map(({ data }) => data.number)) + 1;
  const brief = briefFor(now, source, seen, wish, fps);
  ctx.progress(0.3, "Writing");
  let done = 0;
  const problems = await Promise.all(
    PARTS.map(async (writer, index) => {
      const id = ctx.writes.idFor(`meme/${index}`);
      if (now.has(id)) return [];
      try {
        const meme = await write(ctx, writer, { source, seen, brief, fps, isLater });
        await ctx.writes.signedBy(WRITERS).change(`meme/${index}`, "Wrote a meme", [{ op: "create", kind: "cut", id, projectId: now.project.id, data: toCut(meme, first + index, fps) }]);
        return [];
      } catch (error) {
        ctx.signal.throwIfAborted();
        if (!(error instanceof AgentError)) throw error;
        return [error.message];
      } finally {
        ctx.progress(0.3 + (0.7 * ++done) / PARTS.length, "Writing");
      }
    }),
  );
  const failed = problems.flat();
  if (failed.length === PARTS.length) throw new JobError([...new Set(failed)].join(" "));
  return failed.length > 0 ? `${PARTS.length - failed.length} of three. ${failed.join(" ")}` : "Three more.";
}

export const toCut = (meme: Meme, number: number, fps: number): DataOf<"cut"> => ({ name: nameOf(meme), number, status: "draft", basis: {}, ...writeMeme(meme, fps) });

/** The file, once ALM knows its size and length. He asks the moment it lands. */
async function prepared(ctx: JobContext, now: Snapshot, id: string): Promise<Asset> {
  for (let tries = 0; ; tries += 1) {
    const asset = await ctx.library.find("asset", id, null, ctx.signal);
    if (!asset) throw new JobError("That file isn't in ALM any more.");
    if (!now.mayShow(asset)) throw new JobError("That file stays private, so nobody outside looks at it. The words are yours to write.");
    if (asset.data.width && (asset.data.media === "image" || asset.data.frames)) return asset;
    if (tries === 120) throw new JobError(`${asset.data.name} is still being prepared. Try again in a moment.`);
    await sleep(500, undefined, { signal: ctx.signal });
  }
}

/** Pictures and clips that could carry the idea: the ones whose name or tags it mentions first, then the newest. */
function chooseFrom(now: Snapshot, wish: string): Asset[] {
  const wanted = wordsIn(`${now.project.data.idea ?? now.project.data.title} ${wish}`);
  const score = ({ data }: Asset): number => [...wordsIn(`${data.name} ${data.tags.join(" ")}`)].filter((word) => wanted.has(word)).length;
  return now
    .list("asset")
    .filter((asset) => now.mayShow(asset) && asset.data.derived.poster && asset.data.width && (asset.data.media === "image" || asset.data.media === "video"))
    .filter(({ data }) => data.origin !== "render" && data.origin !== "scratch")
    .sort((a, b) => score(b) - score(a) || (a.id < b.id ? 1 : -1))
    .slice(0, FROM_LIBRARY);
}

const wordsIn = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);

async function see(ctx: JobContext, { asset, choices }: Source, fps: number): Promise<Seen> {
  if (asset) return lookAt(ctx, asset, fps);
  const posters = choices.flatMap(({ data }) => data.derived.poster ?? []);
  return { images: posters.length > 0 ? [await numberedSheet(ctx, posters)] : [], moments: [], frames: 0 };
}

function briefFor(now: Snapshot, { asset, choices }: Source, { moments, frames }: Seen, wish: string, fps: number): string {
  const { idea } = now.project.data;
  const isClip = asset?.data.media === "video";
  const time = (frame: number): string => (frame / fps).toFixed(1);
  const about = ({ in: start, frames: length, peak, because }: Moment): string => `- ${time(start)} to ${time(start + length)}, because of ${because === "sound" ? "a sound" : "a sudden movement"} at ${time(peak)}`;
  const looked = (one: EntityOf<"cut">): Meme | undefined => readMeme(one.data, (id) => now.get("asset", id)?.data);
  return page(
    part("What the director says about it", [idea ?? "", wish].filter((text) => text.trim())),
    part("What you are looking at", [
      isClip ? `Twelve frames from a clip that runs ${time(frames)} seconds, in order, each with its time under it as ${timecode(0, fps)} for minutes, seconds and frames.${asset?.data.derived.peaks ? " It has sound that you can't hear." : ""}` : "",
      asset?.data.media === "image" ? "One picture." : "",
      !asset && choices.length > 0 ? `Pictures from their library, numbered:\n${choices.map(({ data }, index) => `${index + 1}. ${data.name}${data.media === "video" ? " (a clip)" : ""}`).join("\n")}` : "",
      !asset && choices.length === 0 ? "Nothing. There is no picture for this one, so the words do everything." : "",
    ].filter(Boolean)),
    part("Where something seems to happen, in seconds", isClip ? moments.map(about) : ""),
    part("Already made. Don't come back with these, or the same joke in other words", now.list("cut").flatMap((one) => { const meme = looked(one); return meme && wordsOf(meme) ? [`- ${wordsOf(meme)}${one.id === now.project.data.mainCutId ? " (they liked this one)" : ""}`] : []; })),
  );
}

type Job = { source: Source; seen: Seen; brief: string; fps: number; isLater: boolean };

async function write(ctx: JobContext, { model, angle, layouts }: Part, { source, seen, brief, fps, isLater }: Job): Promise<Meme> {
  const all = isLater ? { ...layouts, ...LATER[angle] } : layouts;
  const layoutFor = (asset: Asset | undefined): Layout => (!asset ? all.words : asset.data.media === "video" ? all.clip : all.image);
  const pictureIn = ({ picture }: Answer): Asset | undefined => source.asset ?? source.choices[picture - 1];
  const choice = source.asset || source.choices.length === 0 ? "" : `Set \`picture\` to a number from their library only if that picture makes the joke better than no picture. Otherwise 0. With a clip: ${aboutRoom(all.clip)} With a still: ${aboutRoom(all.image)} With 0: ${aboutRoom(all.words)}`;
  const room = part("Where your words go", choice || `${aboutRoom(layoutFor(source.asset))} Set \`picture\` to 0.`);
  const check = (given: Answer): string | undefined => {
    const layout = layoutFor(pictureIn(given));
    const said = [given.caption, given.second].slice(0, slotsOf(layout).length).map((text) => text.trim());
    if (!said.some(Boolean)) return "The caption is empty.";
    const longest = Math.max(...said.map((text) => text.length));
    return longest > ROOM[layout].most * SLACK ? `That is ${longest} letters. This layout holds ${ROOM[layout].most}.` : undefined;
  };
  const role = page(await readRole("memes/writer"), await readRole(`memes/${angle}`));
  const given = await askFor({ model, role, prompt: page(brief, room), images: seen.images, shape: answer, check }, { folder: ctx.folder, signal: ctx.signal, minutes: MINUTES });
  const asset = pictureIn(given);
  const layout = layoutFor(asset);
  const slots = slotsOf(layout);
  const picture = asset && (await pictureFor(ctx, asset, given, source.asset ? seen.moments : undefined, fps));
  const words = Object.fromEntries([given.caption, given.second].slice(0, slots.length).map((text, index) => [slots[index] ?? "words", tidy(text)]));
  return { layout, words, places: {}, ...(picture && needsPicture(layout) && { picture }), shape: "original", muted: false };
}

/** The type gets smaller for a long line, so a few letters too many are fine. */
const SLACK = 1.15;

/** Curly quotes, and no full stop at the end, because a caption isn't a sentence in a report. */
const tidy = (text: string): string => text.trim().replace(/(?<=\S)'/g, "’").replace(/(?<=^|\s)"(?=\S)/g, "“").replace(/(?<=\S)"/g, "”").replace(/(?<![.…])\.$/, "");

async function pictureFor(ctx: JobContext, { id, data }: Asset, { from, to }: Answer, known: Moment[] | undefined, fps: number): Promise<Picture> {
  const ratio = data.width && data.height ? data.width / data.height : 1;
  const still = { assetId: id, ratio, focus: { x: 50, y: 50 } };
  if (data.media === "image") return { ...still, media: "image", in: 0, frames: 0 };
  const [best] = known ?? (await momentsIn(ctx, data, fps));
  const total = Math.round(((data.durationMs ?? 0) / 1000) * fps) || (best?.frames ?? fps);
  const start = Math.round(from * fps);
  const frames = Math.min(Math.round((to - from) * fps), LONGEST_SECONDS * fps, total - start);
  // Times that make no sense, or a clip the writer saw only one frame of, get the likeliest moment.
  if (known && start >= 0 && frames >= fps) return { ...still, media: "video", in: start, frames };
  return { ...still, media: "video", in: best?.in ?? 0, frames: best?.frames ?? total };
}

export const canTake = (layout: Layout, picture: Picture | undefined): boolean => (!needsPicture(layout) || picture !== undefined) && (!needsClip(layout) || picture?.media === "video");
