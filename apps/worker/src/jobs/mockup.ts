import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { mayGo } from "./draw.ts";
import { toSend } from "./order.ts";
import { listOf, type Wish, wish } from "../../../web/src/cards/note.ts";
import { plainName } from "../../../web/src/film/index.ts";
import { askFor } from "../agents/ask.ts";
import { checkChatGPT } from "../agents/draw-chatgpt.ts";
import { MODELS } from "../agents/models.ts";
import { page, part } from "../agents/prompts.ts";
import { settings } from "../chain.ts";
import { defineJob, type JobContext, JobError, Later } from "../job.ts";
import { detail, log } from "../log.ts";
import { again, type Along, drawPerson, NotWanted } from "../people/draw-person.ts";
import { type Drawer, drawerIn, drawerNow } from "../people/drawer.ts";
import { assetIds, frontOf, type Person, personOf, shelfOf, type Style, styleOf } from "../people/person.ts";
import { showsHow } from "../people/style.ts";
import { FIRST, sketchRank } from "../people/turns.ts";

const version = z.object({ description: z.string(), wardrobe: z.string() });
type Version = z.infer<typeof version>;
/** What a caricaturist would see in their face first. */
const inPhoto = z.extend(version, { typical: z.array(z.string()) });
type Seen = Version & { typical?: string[] };

const HOW_MANY = 3;
/** Until everybody new has asked for their first picture. */
const GATHER_MS = 2_000;
/** Enough to know a face by, and more would drown out the words. */
const MOST_PHOTOS = 3;

/**
 * Draws somebody from the front, in a few versions to choose from, or one version again the way he says. Each
 * joins their mockups the moment it is there, with the words it was drawn from.
 */
export const mockup = defineJob({
  type: "mockup",
  // More than a script has of them, so that everybody's first one is drawn before anybody's second.
  slots: 6,
  input: z.object({
    characterId: z.string(), count: z.optional(z.number()), versions: z.optional(z.array(version)), over: z.optional(z.string()), note: z.optional(wish), change: z.optional(z.string()),
    productId: z.optional(z.string()), run: z.optional(z.string()), settings,
  }),
  result: assetIds,
  async run(ctx, input) {
    const person = await personOf(ctx, input.characterId);
    // Somebody he decided on meanwhile, or let go of, needs no more versions. Unless he asks for them again himself: no run does.
    const isOpen = ({ data }: Person): boolean => data.stage === "mockup" || (!input.run && data.stage !== "extra");
    if (!person || !isOpen(person)) return { assetIds: [] };
    if (person.data.likeness === "blocked") throw new JobError(`${person.data.name || "This person"} is blocked, so nobody draws them.`);
    const shelf = await shelfOf(ctx);
    const style = await styleOf(ctx, input.productId, person.id);
    const { over, note, change = "" } = input;
    const drawer = drawerIn(input.settings);
    const own: Version = { description: person.data.description, wardrobe: person.data.wardrobe };
    // What he put with it: a picture of who this is, or of one thing he wants from it.
    const things = (note?.pictures ?? []).flatMap(({ assetId, what }) => (what ? [{ assetId, what }] : []));
    const them = (note?.pictures ?? []).flatMap(({ assetId, what }) => (what ? [] : [assetId]));
    const base = over ? (person.data.mockups?.find(({ assetId }) => assetId === over) ?? own) : own;
    // What ALM drew of them says nothing about who they are, and beside a new photo no older picture does.
    const drawn = new Set([...(person.data.mockups ?? []).map(({ assetId }) => assetId), ...(person.data.sheet ?? []).flatMap(({ assetId, candidateIds }) => [assetId, ...candidateIds])]);
    const photos = [...new Set([...them, ...person.data.referenceAssetIds.filter((id) => {
      const asset = shelf.get("asset", id)?.data;
      return asset?.media === "image" && !(drawn.has(id) && (them.length > 0 || asset.origin === "generated"));
    })])].slice(0, MOST_PHOTOS);
    const count = input.count ?? HOW_MANY;
    const alike = (one: Seen) => Array.from<Seen>({ length: count }).fill(one);
    const ways = async (): Promise<Seen[]> => {
      if (over) return [await inTheWords(ctx, drawer, base, note, change, things)];
      // He was looking at one of them, and its words are what he goes on from.
      if (them.length > 0) return alike(await asInPhoto(ctx, drawer, input.versions?.[0] ?? own, photos, note));
      if (input.versions) return input.versions;
      return photos.length > 0 ? alike(await asInPhoto(ctx, drawer, own, photos)) : differentWays(ctx, note ? await inTheWords(ctx, drawer, own, note, change, things) : own, count);
    };
    const versions = await ways();
    // Three drawings of one person have to differ in something, and it can't be who they are.
    const strength = (index: number, typical: readonly string[] = []) => (photos.length > 0 && !over && (them.length > 0 || !input.versions) ? (STRENGTHS[index % STRENGTHS.length]?.(typical.length > 0 ? typical : ["whatever is furthest from an ordinary face"]) ?? "") : "");

    // In a run they are cast in the order of how much they are in it.
    const place = input.run && !over ? (shelf.get("project", ctx.projectId)?.data.casting ?? []).filter(({ characterId }) => shelf.get("character", characterId)?.data.stage === "mockup").findIndex(({ characterId }) => characterId === person.id) : -1;
    // Once he has decided, the scenes come before any more versions.
    const isWanted = async (): Promise<boolean> => {
      const now = await personOf(ctx, person.id);
      return now !== undefined && isOpen(now) && frontOf(now.data) === frontOf(person.data);
    };
    ctx.progress(undefined, "Drawing");
    const wasThere = new Set((person.data.mockups ?? []).map(({ assetId }) => assetId));
    // A job that runs again after a crash draws only what is missing.
    const known = new Set((await ctx.library.history(person.id, ctx.signal)).map(({ changeId }) => changeId));
    const settled = await Promise.allSettled(versions.slice(0, count).map(async ({ typical, ...one }: Seen, index) => {
      const step = `mockup/${index}`;
      if (known.has(ctx.writes.idFor(step))) return undefined;
      // The others' jobs begin in the same moment. Whoever goes first there would have every place.
      if (place >= 0) await sleep(index > 0 ? GATHER_MS : Math.min(place, 1) * (GATHER_MS / 4), undefined, { signal: ctx.signal });
      const along: Along[] = [...(over ? [again(over, note, change)] : []), ...photos.map((id) => isThem(shelf.get("asset", id)?.data.photoOfPerson === true, style.assetIds.length > 0)(id)), ...things.map(onlyThis), ...style.assetIds.map(showsHow(style, "The person described above"))];
      const assetId = await drawPerson(ctx, { person, title: `${person.data.name || "Somebody new"}, version ${wasThere.size + index + 1}`, prompt: frontWords(person, one, style), along, last: strength(index, typical), aspect: "2:3, upright", rank: place < 0 ? FIRST : sketchRank(index, place), ...drawer, isWanted }).catch((error: unknown) => {
        if (error instanceof NotWanted) return undefined;
        throw error;
      });
      if (assetId === undefined) return undefined;
      await ctx.writes.signedBy("ALM", ctx.lease).edit(step, person, "Drew somebody new", ({ stage, mockups = [] }) =>
        stage !== person.data.stage || mockups.some((other) => other.assetId === assetId) ? undefined : { mockups: [...mockups, { assetId, ...one, ...(over && { over }), ...(note && { note }) }] });
      return assetId;
    }));
    const failed = settled.flatMap((one) => (one.status === "rejected" ? [one.reason as unknown] : []));
    ctx.signal.throwIfAborted();
    // One that waits for room says so. What is there already stays, and he chooses from that.
    const waits = failed.find((error) => error instanceof Later);
    const made = settled.flatMap((one) => (one.status === "fulfilled" && one.value ? [one.value] : []));
    if (made.length === 0 && failed.length > 0) throw waits ?? failed[0];
    for (const error of failed) log("a version wasn't drawn", { characterId: person.id, error: detail(error) });
    return { assetIds: made };
  },
});

/** How far a drawing goes from the photo it is made from. */
const STRENGTHS: ((typical: readonly string[]) => string)[] = [
  () => "This one is the portrait. Whatever the pictures say of heads, here the head has the size it has on a real person, about a seventh of the height, and every part of the face has the size and the place it has in the photo. Nothing is pushed.",
  (typical) => `This one is a caricature, and it shows at a glance. Whatever the pictures say of heads, here the head is large, about a quarter of the whole height. These are what makes this face, so each is half as big again as in the photo: ${typical.join("; ")}. The rest of the face makes room for them and stays quiet.`,
  (typical) => `This one is the boldest caricature a good caricaturist would dare, and nobody could take it for a portrait. Whatever the pictures say of heads, here the head is a third of the whole height, on a small body with narrow shoulders. These are what makes this face, and each is pushed to more than twice what it is in the photo, so that the outline of the head alone says who it is: ${typical.join("; ")}. The rest of the face is small beside them. It is still this very person, and everybody who knows them laughs because they see it at once.`,
];

/** What somebody looks like in their photos, in words. Without them their hair and clothes would be made up. */
async function asInPhoto(ctx: JobContext, drawer: Drawer, own: Version, photos: readonly string[], note?: Wish): Promise<Seen> {
  const first = note
    ? "The director looked at a drawing made from the words below, and put a photo here to say that this is who it is. So what the photos show of the person takes the place of what was written about their looks, and only what no photo can show stays, such as who they are and what they do. The clothes stay as they are written, and come from the photos only when nothing is written. What the director said about it counts more than both."
    : "What the director wrote about them comes first and stays as it is, also where a photo shows something else, and you add only what it leaves open.";
  const role = `You see photos of one person who becomes a character in a film. Write down what they look like, so that somebody who never saw the photos could draw them: \`description\` is the person, with age, build, the shape of the face, skin, hair and how it is worn, beard, brows, eyes, nose, mouth, ears, glasses and marks. \`wardrobe\` is what they wear, piece by piece with colors, down to the shoes. Several drawings are made from it and have to show the very same clothes, so choose what is left open, such as trousers or a skirt and how many buttons. ${first} Say what is there, never what isn't, never who it is, and nothing about the place, the light or the pose. Four sentences at most for the person and one for the clothes. \`typical\` is what a caricaturist would push in this face: the three things that are furthest from an ordinary face, the strongest first, each in a few words with the way it goes, such as "the nose, long and drooping at the tip". Only the head: its shape, forehead, hair, brows, eyes, nose, ears, cheeks, mouth, beard, jaw or chin.`;
  try {
    const going = (await Promise.all(photos.map(async (id) => ((await mayGo(ctx, id)) ? [id] : [])))).flat();
    if (going.length === 0) return own;
    return await lookAt(ctx, drawer, going, role, inPhoto, page(part("description", own.description), part("wardrobe", own.wardrobe), ...(note ? [part("What the director said", listOf(note))] : [])));
  } catch (error) {
    ctx.signal.throwIfAborted();
    if (error instanceof Later) throw error;
    // The photos still go along with the drawing.
    log("nobody could say what a photo shows", { error: detail(error) });
    return own;
  }
}

/** Asks somebody who sees these pictures. */
async function lookAt<S extends z.ZodMiniType>(ctx: JobContext, { by }: Drawer, pictures: readonly string[], role: string, shape: S, prompt: string): Promise<z.infer<S>> {
  const images = await Promise.all(pictures.map(async (id) => {
    const { sha256, mime } = await toSend(ctx, id);
    return ctx.files.download(sha256, mime, ctx.signal);
  }));
  // ChatGPT looks at them, whoever draws. Asked when it's nearly used up, it could cost credits.
  await checkChatGPT({ folder: ctx.folder, signal: ctx.signal, until: ctx.drawUntil }).catch(async (error: unknown) => {
    // When it draws too, there is nothing to do but wait. Anybody else can draw meanwhile, without its words.
    const isAlone = async () => by === MODELS.photo.provider && (await drawerNow(ctx.http, ctx.signal)).by === by;
    if (!(error instanceof Later) || (await isAlone())) throw error;
    throw new JobError("ChatGPT has no room to look at a picture.", { cause: error });
  });
  return askFor({ model: MODELS.photo, role, prompt: prompt || "Nothing is written down yet.", images, shape }, { folder: ctx.folder, signal: ctx.signal, minutes: 3 });
}

/**
 * As many ways to see the same words. From the same words three drawings are nearly one person, and then there is
 * nothing to choose.
 */
async function differentWays(ctx: JobContext, own: Version, count: number): Promise<Version[]> {
  if (count < 2) return [own];
  const role = `Two short texts say what somebody new in a film looks like: \`description\` is the person, and \`wardrobe\` is what they wear. The director wants to choose from ${count} different people who all fit these words. Write ${count} versions. Everything the words say is said again in each of them, also who this is and what they do, because these words take the place of the old ones. Whatever they leave open, each version decides in its own way, and says so: the build, the shape of the face, the nose, the hair, the skin, the age within a few years, one odd detail, and the clothes. Somebody who sees them side by side has to take them for different people. Say what is there, never what isn't. Two or three sentences for the person and one for the clothes.`;
  const shape = z.object({ versions: z.array(version).check(z.minLength(count)) });
  try {
    const { versions } = await askFor({ model: MODELS.tune, role, prompt: page(part("description", own.description), part("wardrobe", own.wardrobe)), shape }, { folder: ctx.folder, signal: ctx.signal, minutes: 2 });
    return versions;
  } catch (error) {
    ctx.signal.throwIfAborted();
    log("every version is drawn from the same words", { error: detail(error) });
    return Array.from({ length: count }, () => own);
  }
}

/** The words of the version he talked about, with what he said in them. Otherwise the next picture would bring the old one back. */
async function inTheWords(ctx: JobContext, drawer: Drawer, was: Version, note: Wish | undefined, change: string, things: readonly Thing[] = []): Promise<Version> {
  const said = [note && listOf(note), change].filter(Boolean).join("\n");
  if (!said) return { description: was.description, wardrobe: was.wardrobe };
  const role = "Two short texts say what somebody looks like: `description` is the person, and `wardrobe` is what they wear. The director looked at their picture and said what should be different. Change the words so that they say what they want now, and copy everything else letter for letter. Say what is there, never what isn't. If they only want another pose, light or mood, change nothing.";
  const prompt = page(part("description", was.description), part("wardrobe", was.wardrobe), part("What they said", said));
  try {
    const shown = (await Promise.all(things.map(async (one) => ((await mayGo(ctx, one.assetId)) ? [one] : [])))).flat();
    if (shown.length === 0) return await askFor({ model: MODELS.tune, role, prompt, shape: version }, { folder: ctx.folder, signal: ctx.signal, minutes: 2 });
    // Without words of its own, the next drawing of them would lose it.
    const each = shown.map(({ what }, index) => `Picture ${index + 1} is only for this: ${what}.`).join(" ");
    return await lookAt(ctx, drawer, shown.map(({ assetId }) => assetId), `${role} They put pictures with it. ${each} Say in the words what that looks like there, with its colors and what it is made of, so that somebody who never saw the picture could draw it. Say nothing else of what a picture shows, and nothing of a person in it.`, version, prompt);
  } catch (error) {
    ctx.signal.throwIfAborted();
    if (error instanceof Later) throw error;
    log("the words of a version stay as they were", { error: detail(error) });
    return { description: was.description, wardrobe: was.wardrobe };
  }
}

function frontWords({ data }: Person, { description, wardrobe }: Version, { words, assetIds }: Style): string {
  // A name can be a real person's, and says nothing about a face.
  const without = plainName(data.name) ? description.replaceAll(data.name, "They") : description;
  return [
    words && `This is what everything looks like here. It comes before anything else:\n${words}`,
    "One person for the character sheet of a film: full length from the top of the head to the soles of the shoes, straight from the front, standing relaxed with arms hanging at the sides and the hands empty, looking into the lens with a neutral face. Even, soft light. A plain light grey background with nothing else in it. Nobody else is in the picture.",
    [without.trim(), wardrobe.trim() && `Wears: ${wardrobe.trim()}`].filter(Boolean).join("\n\n"),
    // Said of somebody who is made of felt, it brings back a live actor.
    assetIds.length > 0 ? "This is one certain person and not a type." : "This is one certain person and not a type: an uneven face, a build that isn't perfect.",
  ].filter(Boolean).join("\n\n");
}

type Thing = { assetId: string; what: string };

/** He wants one thing from this picture, and it says nothing about who anybody is. */
const onlyThis = ({ assetId, what }: Thing): Along => ({
  assetId,
  isNeeded: true,
  words: (picture) => `Picture ${picture} is one the director put with what they said. Take only this from it: ${what}. Match it closely, and make it in the way everything here is made. Nothing else comes from that picture: not the person in it, nor their face, hair, build or pose, not the other clothes, the light, the place or how that picture was made.`,
});

/** A photo of them, or a picture they came to ALM with. What was drawn for a film also shows how that film is made. */
const isThem = (isPhoto: boolean, hasStyle: boolean) => (assetId: string): Along => ({
  assetId,
  words: (picture) => {
    const rest = isPhoto || hasStyle ? "Take nothing else from it: not the pose, the light, the place or how that picture was made." : "Make the new picture in the same way, from the same materials, by the same hands. Take nothing else from it: not the pose, the light or the place.";
    return `Picture ${picture} is the person this is about. Draw this very person, so that anybody who knows them recognizes them at once: the shape of the head, hairline, hair, beard, brows, eyes, nose, mouth, skin and build. Where the words above say something else, the words are right and that picture is wrong. ${rest}`;
  },
});
