import * as z from "zod/mini";
import { isStill, LAYOUTS, type MemeCut, nameOf, type Picture, readMeme, relayout, SHAPES, slotsOf, writeMeme } from "../../../web/src/memes/meme.ts";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { clipFrames } from "../../../web/src/film/timing.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { CREW } from "../crew/words.ts";
import { type JobContext, JobError } from "../job.ts";
import type { Snapshot } from "../snapshot.ts";
import { describeBrand } from "../writers/brief.ts";
import { canTake, writeMemes } from "./options.ts";
import { momentsIn } from "./see.ts";

type Cut = EntityOf<"cut">;
type CutData = DataOf<"cut">;
export type Told = { reply: string; changeIds: string[]; places: { label: string }[] };

const optional = z.optional;
const answer = z.object({
  /** One change to one option. What is left out stays as it is. */
  edits: z.array(
    z.object({
      number: z.number(),
      first: optional(z.string()),
      second: optional(z.string()),
      layout: optional(z.enum(LAYOUTS)),
      shape: optional(z.enum(SHAPES)),
      sound: optional(z.boolean()),
      from: optional(z.number()),
      to: optional(z.number()),
    }),
  ),
  /** A wish for three new ones, or nothing. */
  more: optional(z.string()),
  export: optional(z.number()),
  reply: z.string(),
});
type Edit = z.infer<typeof answer>["edits"][number];

/** Asking for something in a meme project. The answer is a list of edits, and this makes them. */
export async function talk(ctx: JobContext, now: Snapshot, { prompt, cutId }: { prompt: string; cutId?: string | undefined }): Promise<Told> {
  const cuts = now.list("cut").sort((a, b) => a.data.number - b.data.number || a.id.localeCompare(b.id));
  // Its place in this list, which only one can have. Two rounds at once may give their cuts the same number.
  const placeOf = (cut: Cut): number => cuts.indexOf(cut) + 1;
  const onScreen = now.get("cut", cutId) ?? now.get("cut", now.project.data.mainCutId);
  const said = await askFor(
    {
      model: MODELS.crew,
      role: await readRole("memes/crew"),
      prompt: page(
        part("The project", [now.project.data.title, now.project.data.idea ?? ""].filter(Boolean)),
        part("The brand", describeBrand(now)),
        part("What there is", cuts.map((cut) => `${placeOf(cut)}. ${describe(now, cut)}`)),
        part("Where something happens in the clip, in its seconds", await happenings(ctx, now, onScreen ?? cuts[0])),
        part("What is on their screen", onScreen ? `Number ${placeOf(onScreen)}` : "All of them"),
        part("The director says", prompt),
      ),
      shape: answer,
      check: ({ edits }) => {
        const missing = edits.find(({ number }) => !cuts[number - 1]);
        const backwards = edits.find(({ from = 0, to = Number.POSITIVE_INFINITY }) => to <= from);
        return missing ? `There is no number ${missing.number}.` : backwards && `Number ${backwards.number} would end before it starts.`;
      },
    },
    { folder: ctx.folder, signal: ctx.signal, minutes: 1.5 },
  );

  const changeIds: string[] = [];
  /** Where the edits to a number go. After the first edit of an approved one, that is its new version. */
  const targets = new Map(cuts.map((cut) => [placeOf(cut), cut.id]));
  for (const [index, edit] of said.edits.entries()) {
    const made = await editOne(ctx, now, `edit/${index}`, targets.get(edit.number) ?? "", edit);
    if (!made) continue;
    changeIds.push(made.changeId);
    targets.set(edit.number, made.cutId);
  }
  if (said.more !== undefined) {
    await writeMemes(ctx, now, { assetId: newestPicture(now, onScreen ?? cuts.at(-1)), wish: said.more });
  }
  const wanted = said.export === undefined ? undefined : targets.get(said.export);
  if (wanted) await startExport(ctx, now, wanted);
  return { reply: said.reply, changeIds, places: said.edits.map(({ number }) => ({ label: cuts[number - 1]?.data.name ?? "" })) };
}

/** Changes one option, or makes its next version when it is approved, because an approved cut is fixed. */
async function editOne(ctx: JobContext, now: Snapshot, step: string, cutId: string, edit: Edit): Promise<{ cutId: string; changeId: string } | undefined> {
  const projectId = now.project.id;
  const writes = ctx.writes.signedBy(CREW);
  const isDone = await writes.edit(step, { kind: "cut", id: cutId, projectId }, "Changed the picture", (data) => (data.status === "approved" ? undefined : applied(now, data, edit)));
  if (isDone) return { cutId, changeId: writes.idFor(step) };
  const old = await ctx.library.find("cut", cutId, projectId, ctx.signal);
  if (old?.data.status !== "approved") return undefined;
  const { renderAssetId: _made, soundCheck: _heard, ...kept } = old.data;
  const numbers = (await ctx.library.project(projectId, ctx.signal)).flatMap((one) => (one.kind === "cut" ? [one.data.number] : []));
  const id = writes.idFor(`${step}/version`);
  const data: CutData = { ...kept, ...applied(now, old.data, edit), number: Math.max(...numbers) + 1, parentId: old.id, status: "draft" };
  await writes.change(step, "Made a new version", [{ op: "create", kind: "cut", id, projectId, data }]);
  return { cutId: id, changeId: writes.idFor(step) };
}

/** It can't watch the clip, so it hears where the bang is. */
async function happenings(ctx: JobContext, now: Snapshot, cut: Cut | undefined): Promise<string[]> {
  const asset = now.get("asset", cut && readMeme(cut.data, (id) => now.get("asset", id)?.data)?.picture?.assetId);
  if (!cut || asset?.data.media !== "video") return [];
  const { fps } = cut.data.format;
  return (await momentsIn(ctx, asset.data, fps)).map(({ peak, because }) => `- ${(peak / fps).toFixed(1)}, ${because === "sound" ? "a sudden sound" : "a sudden movement"}`);
}

function newestPicture(now: Snapshot, cut: Cut | undefined): string | undefined {
  const shown = cut && readMeme(cut.data, (id) => now.get("asset", id)?.data)?.picture?.assetId;
  const added = now.list("reference").filter(({ data }) => data.assetId).sort((a, b) => (a.id < b.id ? 1 : -1))[0]?.data.assetId;
  return shown ?? added;
}

function describe(now: Snapshot, cut: Cut): string {
  const meme = readMeme(cut.data, (id) => now.get("asset", id)?.data);
  const { fps } = cut.data.format;
  if (meme) {
    const { layout, words, shape, picture, muted } = meme;
    const said = slotsOf(layout).map((slot, index) => `${index === 0 ? "first" : "second"}: “${words[slot] ?? ""}”`).join(", ");
    const clip = picture?.media === "video" ? `, clip from ${(picture.in / fps).toFixed(1)} to ${((picture.in + picture.frames) / fps).toFixed(1)} s, sound ${muted ? "off" : "on"}` : "";
    const approved = cut.data.status === "approved" ? " They approved it, so a change makes a new version and this one stays." : "";
    return `${layout}, ${shape}${clip}. ${said}${approved}`;
  }
  return "Something else.";
}

/** The cut after one edit. Nothing when the edit changes nothing. */
export function applied(now: Pick<Snapshot, "get">, data: CutData, edit: Edit): (MemeCut & { name: string }) | undefined {
  const meme = readMeme(data, (id) => now.get("asset", id)?.data);
  const { fps } = data.format;
  const { first, second, sound } = edit;
  if (!meme) return undefined;
  const { layout } = edit;
  if (layout && !canTake(layout, meme.picture)) throw new JobError(`Number ${edit.number} has no ${meme.picture ? "clip" : "picture"} for that layout.`);
  const next = layout ? relayout(meme, layout) : meme;
  const [one = "words", two] = slotsOf(next.layout);
  const words = { ...next.words, ...(first !== undefined && { [one]: first }), ...(two && second !== undefined && { [two]: second }) };
  const { picture } = next;
  const source = now.get("asset", picture?.assetId)?.data;
  const shape = edit.shape ?? next.shape;
  const trimmed = picture?.media === "video" ? { ...picture, ...trim(picture, source && clipFrames(source, fps), edit, fps) } : picture;
  const changed = { ...next, words, shape, ...(trimmed && { picture: trimmed }), muted: sound === undefined ? next.muted : !sound };
  return { name: nameOf(changed), ...writeMeme(changed, fps) };
}

/** The part it asked for, as far as the clip goes. Half a second is the least, like under his own hand. */
function trim({ in: start, frames }: Picture, total = start + frames, { from, to }: Edit, fps: number): Pick<Picture, "in" | "frames"> {
  const least = Math.min(total, Math.round(fps / 2));
  const first = Math.min(total - least, Math.max(0, from === undefined ? start : Math.round(from * fps)));
  // A later start keeps the end, unless it is already past it. Then the whole part moves.
  const asked = to === undefined ? (start + frames > first ? start + frames : first + frames) : Math.round(to * fps);
  return { in: first, frames: Math.min(total, Math.max(first + least, asked)) - first };
}

async function startExport({ http, library, writes, signal }: JobContext, now: Snapshot, cutId: string): Promise<void> {
  const cut = await library.find("cut", cutId, now.project.id, signal);
  if (!cut) return;
  const { id, rev, data } = cut;
  const meme = readMeme(data, (asset) => now.get("asset", asset)?.data);
  const presets = [meme && !isStill(meme) ? "master" : "picture"];
  const json = { id: writes.idFor("export"), type: "export", projectId: now.project.id, input: { cutId: id, rev, presets, audience: "private" } };
  await http.signedBy(CREW).send("/api/jobs", { method: "POST", json, signal });
}
