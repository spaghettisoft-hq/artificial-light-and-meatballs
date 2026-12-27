import { copyFile, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { ffmpeg } from "../../../../engines/tool.ts";
import { wish } from "../../../web/src/cards/note.ts";
import { isOfOldFront } from "../../../web/src/cast/old-front.ts";
import type { LookOfThem } from "../../../web/src/kit/kit-of.ts";
import type { DataOf, PatchOf } from "../../../web/src/protocol/index.ts";
import { settings } from "../chain.ts";
import { defineJob, type JobContext, JobError, Later } from "../job.ts";
import { detail, log } from "../log.ts";
import { isFreeDrawingProvider } from "../providers/registry.ts";
import { again, type Along, drawOnly, drawPerson, keep, NotWanted } from "../people/draw-person.ts";
import { assetIds, frontOf, isUsual, lookOf, lookPatch, type Person, personOf, type Place, shelfOf, styleOf } from "../people/person.ts";
import { type Drawer, drawerIn } from "../people/drawer.ts";
import { findTheWay } from "../people/proof.ts";
import { showsHow } from "../people/style.ts";
import { FIRST, LATER } from "../people/turns.ts";
import { oneView, poseView, type View, VIEWS } from "../people/views.ts";
import { isFilled, newFacts, readColors, type Words, writeWords } from "../people/words.ts";

const only = z.object({
  place: z.enum(["front", "threeQuarter", "side", "back", "face", "pose", "hands", "clip"]),
  feeling: z.optional(z.enum(["neutral", "happy", "sad", "angry", "surprised", "afraid"])),
  outfitId: z.optional(z.string()), over: z.optional(z.string()), note: z.optional(wish),
  /** How many to choose from, and what should be different, in a sentence. */
  count: z.optional(z.number()), change: z.optional(z.string()),
});

/** How ALM signs what it finds out about somebody. */
const ALM = "ALM";

/**
 * Makes somebody whole from the front he approved: every other view, the faces, the hands, who they are and how
 * they talk, and then the way to get them right again. Each part is saved as it comes, so he can watch, and a job
 * that runs again only does what is missing. What he filled in himself stays.
 */
export const develop = defineJob({
  type: "develop",
  // Most of them wait for their turn. One place that he wants again has to get as far as that.
  slots: 6,
  input: z.object({ characterId: z.string(), lookId: z.optional(z.string()), only: z.optional(only), run: z.optional(z.string()), settings }),
  result: assetIds,
  async run(ctx, input) {
    const person = await personOf(ctx, input.characterId);
    if (!person) return { assetIds: [] };
    if (person.data.likeness === "blocked") throw new JobError(`${person.data.name || "This person"} is blocked, so nobody draws them.`);
    const front = frontOf(lookOf(person, input.lookId));
    if (!front && input.lookId !== undefined) return { assetIds: await frontOfLook(ctx, person, input.lookId, drawerIn(input.settings), input.only) };
    if (!front) throw new JobError("Approve a picture of them from the front first. Everything else is made to match it.");
    const sheet = new SheetOf(ctx, person, front, input.lookId, drawerIn(input.settings));
    if (input.only) return { assetIds: await sheet.again(input.only) };
    return { assetIds: await sheet.whole() };
  },
});

/** More would only be alike. */
const MOST_AGAIN = 3;

class SheetOf {
  private readonly ctx: JobContext;
  private readonly person: Person;
  private readonly front: string;
  private readonly lookId: string | undefined;
  private readonly drawer: Drawer;
  private readonly made: string[] = [];
  private readonly underWay = new Set<string>();

  constructor(ctx: JobContext, person: Person, front: string, lookId: string | undefined, drawer: Drawer) {
    this.ctx = ctx;
    this.person = person;
    this.front = front;
    this.lookId = lookId;
    this.drawer = drawer;
  }

  /** One picture again, the way he says, or a few to choose from. */
  async again({ place, feeling, outfitId, over, note, count = 1, change = "" }: z.infer<typeof only>): Promise<string[]> {
    const { data } = this.person;
    const look = lookOf(this.person, this.lookId);
    const outfit = outfitId === look.usualOutfitId ? undefined : look.outfits?.find(({ id }) => id === outfitId);
    const isHere = (one: Place) => one.place === place && one.feeling === feeling && (one.outfitId === look.usualOutfitId ? undefined : one.outfitId) === outfit?.id;
    const known = look.sheet?.find((one) => (over === undefined ? isHere(one) : one.assetId === over || one.candidateIds.includes(over)));
    const view = oneView({ place, ...(feeling && { feeling }), ...(known?.label && { label: known.label }) }, data.mannerisms, outfit && (outfit.words.trim() || outfit.name.trim()));
    const wanted = over || !change ? view : { ...view, prompt: `${view.prompt}\n\nWhat the director wants of this one: ${change}` };
    const into = { ...(known && { id: known.id }), ...(outfit && { outfitId: outfit.id }) };
    const settled = await Promise.allSettled(Array.from({ length: Math.min(MOST_AGAIN, Math.max(1, count)) }, (_, copy) => this.draw(wanted, { rank: FIRST, copy, ...(over && { over: again(over, note, change) }), into })));
    this.ctx.signal.throwIfAborted();
    // One to choose from is better than none.
    const [failed] = settled.flatMap((one) => (one.status === "rejected" ? [one.reason as unknown] : []));
    if (failed && this.made.length === 0) throw failed;
    return this.made;
  }

  async whole(): Promise<string[]> {
    const { ctx } = this;
    const words = this.words();
    // It is looked at below. Until then nobody hears that it went wrong.
    words.catch(() => undefined);
    const views = VIEWS.map((view) => this.draw(view, { rank: LATER }));
    const pose = words.then((known) => (known ? this.draw(poseView(known.mannerisms), { rank: LATER }) : undefined));
    const settled = await Promise.allSettled([...views, pose]);
    ctx.signal.throwIfAborted();
    const failed = settled.flatMap((one) => (one.status === "rejected" ? [one.reason as unknown] : []));
    // He chose another front meanwhile, and that one brings its own.
    if (failed.some((error) => error instanceof NotWanted)) return this.made;
    const waits = failed.find((error) => error instanceof Later);
    // What is there stays, and the rest goes on when there is room.
    if (waits) throw waits;
    const known = await words;
    if (failed.length === views.length + 1) throw failed[0];
    for (const error of failed) log("a view wasn't drawn", { characterId: this.person.id, error: detail(error) });
    if (!(await this.isStill())) return this.made;
    await this.way(known);
    if (failed.length > 0) throw new JobError(`${failed.length === 1 ? "One picture" : `${failed.length} pictures`} of ${this.person.data.name || "them"} didn’t come out. Press “Draw what is missing” to try again.`);
    return this.made;
  }

  /** Who they are and how they talk. Every look of somebody is the same person, so only the first one writes it. */
  private async words(): Promise<Words | undefined> {
    const { ctx, person } = this;
    const path = await this.frontHere();
    const words = await writeWords(ctx, await shelfOf(ctx), person, path);
    const colors = await readColors(path, words.colors, ctx.signal);
    await this.edit("words", "Got to know somebody", (data) => {
      const look = lookOf({ ...person, data }, this.lookId);
      // The scenes drawn so far were drawn from these words. With others they would all look out of date.
      const outfit = { id: ctx.writes.idFor("outfit"), name: words.outfit.name, words: data.wardrobe.trim() || words.outfit.words };
      const theirs = {
        ...(!isFilled(look.colors) && colors.length > 0 && { colors }),
        ...(!isFilled(look.outfits) && { outfits: [outfit], usualOutfitId: outfit.id }),
      };
      const patch = { ...(this.lookId === undefined && newFacts(data, words)), ...(Object.keys(theirs).length > 0 && lookPatch(data, this.lookId, theirs)) };
      return Object.keys(patch).length > 0 ? patch : undefined;
    });
    return words;
  }

  /** Tries out how to get them right, once, and keeps it with the pictures that show it. */
  private async way(words: Words | undefined): Promise<void> {
    const now = await personOf(this.ctx, this.person.id);
    const look = now && lookOf(now, this.lookId);
    if (!now || !look || !words || look.recipes?.some(({ provider }) => isFreeDrawingProvider(provider))) return;
    this.ctx.progress(undefined, "Trying them out in two scenes");
    const wears = look.outfits?.find(({ id }) => id === look.usualOutfitId)?.words ?? words.outfit.words;
    const way = await findTheWay(this.ctx, { person: now, front: this.front, exactly: words.exactly, wears, drawer: this.drawer }).catch((error: unknown) => {
      this.ctx.signal.throwIfAborted();
      if (error instanceof Later) throw error;
      log("nobody could try them out", { characterId: now.id, error: detail(error) });
      return undefined;
    });
    if (!way) return;
    const id = this.ctx.writes.idFor("way");
    await this.edit("way", "Found out how to get somebody right", (data) => {
      const { recipes = [], ...theirs } = lookOf({ ...now, data }, this.lookId);
      return frontOf(theirs) !== this.front || recipes.some((one) => one.id === id) ? undefined : lookPatch(data, this.lookId, { recipes: [...recipes, { id, ...way }] });
    });
  }

  /** Draws one view, unless its places have a picture, and puts it there for him to look at. */
  private async draw(view: View, { rank, over, into, copy = 0 }: { rank: number; over?: Along; into?: { id?: string; outfitId?: string }; copy?: number }): Promise<void> {
    const { ctx, person, front } = this;
    const known = lookOf(person, this.lookId);
    const shelf = await shelfOf(ctx);
    const isThere = (one: View["places"][number]) => (known.sheet ?? []).some((place) => place.place === one.place && place.feeling === one.feeling && isUsual(known, place) && (place.assetId !== undefined || place.candidateIds.some((id) => !isOfOldFront(shelf, { ...person.data, ...known }, id))));
    const missing = view.places.filter((one) => into !== undefined || !isThere(one));
    if (missing.length === 0) return;
    const drawn = await drawOnly(ctx, { prompt: view.prompt, along: [{ assetId: front, isNeeded: true, words: () => "" }, ...(over ? [over] : [])], aspect: view.aspect, rank, ...this.drawer, isWanted: () => this.isStill(), onStart: () => this.say(view, true), onStop: () => this.say(view, false) }).finally(() => this.say(view, false));
    const name = person.data.name || "Somebody";
    const pieces = view.places.length === 1 ? [drawn] : (await inSquares(drawn.made.path, ctx)).map((path) => ({ ...drawn, made: { ...drawn.made, path, mime: "image/png" }, aspect: "1:1" }));
    const kept = await Promise.all(view.places.map(async (one, index) => {
      const piece = pieces[index];
      if (!piece || !missing.includes(one)) return [];
      return [{ one, assetId: await keep(ctx, person, `${name}, ${one.feeling ? `${one.feeling} face` : view.title}`, piece) }];
    }));
    const all = kept.flat();
    this.made.push(...all.map(({ assetId }) => assetId));
    await this.edit(`view/${view.key}${copy ? `/${copy}` : ""}`, `Drew ${view.saying}`, (data) => {
      const look = lookOf({ ...person, data }, this.lookId);
      if (frontOf(look) !== front) return undefined;
      return lookPatch(data, this.lookId, { sheet: all.reduce((places, { one, assetId }) => withPicture(places, one, assetId, into, ctx.writes.idFor(`place/${view.key}/${one.feeling ?? ""}`), look), [...(look.sheet ?? [])]) });
    });
  }

  /** Whether this is still their front. He may have taken his yes back, or said it to another one. */
  private async isStill(): Promise<boolean> {
    const now = await personOf(this.ctx, this.person.id);
    return now !== undefined && frontOf(lookOf(now, this.lookId)) === this.front;
  }

  private say(view: View, isStarting: boolean): void {
    if (isStarting) this.underWay.add(view.saying);
    else this.underWay.delete(view.saying);
    const all = [...this.underWay];
    if (all.length > 0) this.ctx.progress(undefined, `Drawing ${all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all.at(-1)}` : all[0]}`);
  }

  private async edit(step: string, label: string, decide: (data: DataOf<"character">) => PatchOf<"character"> | undefined): Promise<void> {
    await this.ctx.writes.signedBy(ALM, this.ctx.lease).edit(step, this.person, label, decide);
  }

  private async frontHere(): Promise<string> {
    const { library, files, folder, signal } = this.ctx;
    const asset = await library.find("asset", this.front, null, signal);
    if (!asset) throw new JobError("The front view isn't in ALM any more.");
    const { derived, sha256, mime } = asset.data;
    const path = join(folder, "front.png");
    const known = await files.download(derived.proxy ?? sha256, derived.proxy ? "image/webp" : mime, signal);
    if (mime === "image/png" && !derived.proxy) await copyFile(known, path);
    else await ffmpeg(["-i", known, "-frames:v", "1", path], { signal });
    return path;
  }
}

/**
 * The same person made another way. It starts with their front, from the one he approved in the first look, and
 * waits for his yes like any other new face. Once there is one to choose from, only he asks for another.
 */
async function frontOfLook(ctx: JobContext, person: Person, lookId: string, drawer: Drawer, wanted?: z.infer<typeof only>): Promise<string[]> {
  const { productId, name, sheet } = person.data.looks?.find(({ id }) => id === lookId) ?? {};
  const first = frontOf(person.data);
  if (!first) throw new JobError("Approve a picture of them from the front first. Every other look is made from it.");
  if (!wanted && sheet?.some(({ place, candidateIds }) => place === "front" && candidateIds.length > 0)) return [];
  const style = await styleOf({ ...ctx, projectId: null }, productId, person.id);
  ctx.progress(undefined, "Drawing the front");
  const assetId = await drawPerson(ctx, {
    person, title: `${person.data.name || "Somebody"}, ${name || "another look"}, front`, aspect: "2:3, upright", rank: FIRST, ...drawer,
    prompt: [style.words && `This is what everything looks like here. It comes before anything else:\n${style.words}`, "The person in Picture 1, made the way things are made here. It is the same person and everybody who knows them sees that at once: the shape of the head, hairline, hair, beard, brows, eyes, nose, mouth, marks, skin, age and build, and the same clothes. What is different is only what they are made of and how they are drawn. Full length from the top of the head to the soles of the shoes, straight from the front, standing relaxed with arms hanging, in front of a plain light grey background. Nobody else is in the picture."].filter(Boolean).join("\n\n"),
    along: [{ assetId: first, isNeeded: true, words: () => "Picture 1 is who this is. Take from it the person, and not how that picture was made." }, ...style.assetIds.map(showsHow(style, "The person in Picture 1")), ...(wanted?.over ? [again(wanted.over, wanted.note, "")] : [])],
  });
  await ctx.writes.signedBy(ALM, ctx.lease).edit("front", person, "Drew somebody another way", (data) =>
    lookPatch(data, lookId, { sheet: withPicture([...(lookOf({ ...person, data }, lookId).sheet ?? [])], { place: "front" }, assetId, undefined, ctx.writes.idFor("place/front")) }));
  return [assetId];
}

/** A sheet with one more picture for him to look at. An approved one stays, and the newest comes before the older ones. */
export function withPicture(sheet: Place[], one: View["places"][number], assetId: string, into: { id?: string; outfitId?: string } | undefined, id: string, look: Pick<LookOfThem, "outfits" | "usualOutfitId"> = {}): Place[] {
  const isIt = (place: Place) => (into?.id ? place.id === into.id : place.place === one.place && place.feeling === one.feeling && (into?.outfitId ? place.outfitId === into.outfitId : isUsual(look, place)));
  const known = sheet.find(isIt);
  if (!known) return [...sheet, { id, place: one.place, ...(one.feeling && { feeling: one.feeling }), ...(one.label && { label: one.label }), ...(into?.outfitId && { outfitId: into.outfitId }), candidateIds: [assetId] }];
  if (known.assetId === assetId || known.candidateIds.includes(assetId)) return sheet;
  return sheet.map((place) => (place === known ? { ...place, candidateIds: [assetId, ...place.candidateIds] } : place));
}

/** Cuts a page of six faces, two rows of three, into its squares. */
export async function inSquares(path: string, { folder, signal }: Pick<JobContext, "folder" | "signal">): Promise<string[]> {
  const own = await mkdtemp(join(folder, "faces-"));
  // A hair off each edge, so nothing of the neighbor shows.
  const cut = (column: number, row: number) => `crop=floor(iw/3*0.985/2)*2:floor(ih/2*0.985/2)*2:iw/3*${column}+iw/3*0.0075:ih/2*${row}+ih/2*0.0075`;
  return Promise.all([0, 1, 2, 3, 4, 5].map(async (index) => {
    const out = join(own, `${index}.png`);
    await ffmpeg(["-i", path, "-vf", cut(index % 3, Math.floor(index / 3)), "-frames:v", "1", out], { signal });
    return out;
  }));
}
