import { castIn, peopleHere, uncastIn } from "../cast/parts";
import { characterWords, MANNERISMS, promptText, SEATS, setWords } from "../cast/prompt";
import { listOf, type Wish, wish } from "../cards/note";
import { kitOf } from "../kit/kit-of";
import { knownIn } from "../kit/known";
import type { EntityOf, Recipe } from "../protocol";
import type { Reader } from "../store/reader";
import { beatsOf, cardWords, isLocked, type Scene, scenesOf, type Shot, shotsOf, timesOf } from "../story/read";
import { type Chain, chainIn, chainOf, type Link, lockIn, type Place, placeIn as placeInSet, stagedFrame, staleStill, stillComing, stillOf } from "./chain";
import { type Engine, engineOf, FREE, isDrawing, isForDrawing, MODEL, SETTINGS } from "./drawn-by";
import { modelNamed, PROVIDER, settingsFor } from "./models/models";
import { canBeDrawnEmpty, emptySetWords, lookPictures, placePicture } from "./place-picture";
import { cameraWords, lookWords, type PromptSource, stillPrompt, whatWeSee } from "./prompt";
import { aboutPlace, coveredBeats, faceName, isOurCamera, materialsOf, namesHere, namesProduct, peopleIn, placeOf, plainWords, productIn, promptSource, seatListOf, shotsInOrder, type Take, takeInFilm, takesOf, whoIsWhere } from "./read";
import { approvedViews, pictureToDraw } from "./look-of";
import { canonicalPrompt } from "./sanitize";
import { inCamera, onScreensIn } from "./screens";

export { type Engine, isDrawing, isForDrawing, staleStill };

/** A drawing of the same film that goes along, so the people in it stay who they are and the place stays that place. The worker waits until it is there. */
export type Earlier = { takeId: string; shows: string[]; place?: string };
/** Somebody in a drawing. The id holds when they get another name. */
type Shown = { id?: string; name: string };

/** What a still of a set follows, with the frame of its clip in 3D. */
type Follows = { chain: Chain; keyframeId: string | undefined };

/**
 * Exactly what is priced and sent for a drawing of a shot. Its own last drawing never goes along, or a mistake would come
 * back. With a frame in 3D that one comes before every other picture, because it says where everything is.
 */
export function stillRecipe(store: Reader, shot: Shot, engine: Engine = "free", after: readonly Earlier[] = [], said = "", follows?: Follows): Recipe {
  const model = modelNamed(MODEL);
  if (!model) throw new Error(`The catalogue has no ${MODEL}. Run scripts/higgsfield-models.mjs.`);
  const aspect = store.get("project", shot.projectId)?.data.aspect ?? "16:9";
  const source = sceneSource(store, shot, said, engine);
  const photosOf = ({ data }: EntityOf<"character">) => data.referenceAssetIds.filter((id) => store.get("asset", id)?.data.media === "image").slice(0, 1);
  const { onScreen = [] } = source;
  const people = [...source.people, ...onScreen.map(({ person }) => person)].flatMap((one) => (engine === "paid" ? photosOf(one) : (pictureToDraw(store, one, shot.projectId) ?? [])));
  const places = engine === "paid" ? materialsOf(store, shot).places : [];
  const settings = settingsFor(model, 0, aspect, { people, places });
  const { params } = settings;
  // The free one takes everybody's picture. Whoever's stayed here would get their face from an earlier drawing.
  const referenceAssetIds = engine === "free" ? [...new Set(people)] : settings.referenceAssetIds;
  const subjects = [...source.people, ...(source.place ? [source.place] : [])];
  const onIt = (id: string) => onScreen.find(({ person }) => person.data.referenceAssetIds.includes(id) || pictureToDraw(store, person, shot.projectId) === id);
  const photos = referenceAssetIds.map((id) => (onIt(id) ? faceName(onIt(id)!.person, onIt(id)!.where) : subjects.find((one) => one.data.referenceAssetIds.includes(id) || (one.kind === "character" && pictureToDraw(store, one, shot.projectId) === id))?.data.name) || "someone");
  const prompt = stillPrompt(source, photos, follows !== undefined);
  if (engine === "free") {
    const { chain, keyframeId } = follows ?? {};
    const lock = keyframeId === undefined ? [] : [keyframeId];
    // It comes after the people, and says for itself what it is there for.
    const { name, pictureId } = source.product ?? {};
    const isShown = pictureId !== undefined && !referenceAssetIds.includes(pictureId);
    // The first still of the set shows the place already, as everybody saw it there.
    const room = source.place && !chain?.master ? placePicture(store, source.place) : undefined;
    const extra = [...(room ? [room] : []), ...(isShown ? [pictureId] : [])].filter((id) => !referenceAssetIds.includes(id));
    // It has no settings of its own. The shape goes into its words, and so does whose picture each one is.
    const { aspect_ratio, roles } = params;
    // They come last, and `look` says how many they are. One of them may be somebody's own picture as well.
    const { closeUps: own, isForPlace } = lookFor(store, shot);
    // How everybody is made shows on the first still of the set as well.
    const known = chain?.master || own.length > 0 || lookPictures(store, shot.projectId).length > 0 ? undefined : knownFor(store, shot, source, new Set(after.flatMap(({ shows }) => shows)));
    const closeUps = known ? [known] : own;
    const setId = source.place?.id;
    return { ...FREE, prompt, params: { aspect_ratio, ...(setId && { setId }), ...(onScreen.length > 0 && { onScreen: onScreen.map(({ person }) => person.id) }), ...(photos.length > 0 && { pictures: photos }), ...(room && { place: source.place?.data.name || "the place" }), ...(isShown && { product: name }), ...(closeUps.length > 0 && { look: closeUps.length, ...(isForPlace && { lookFor: "place" }), ...(known && { known: true }) }), ...((roles !== undefined || lock.length + extra.length + closeUps.length > 0) && { roles: { ...(roles as Record<string, string> | undefined), ...Object.fromEntries([...lock, ...referenceAssetIds, ...extra, ...closeUps].map((id) => [id, "image_references"])) } }), ...(after.length > 0 && { after }), ...(chain && { chain }), shows: namesIn(store, shot).map((one): Shown => ({ ...(one.id && { id: one.id }), name: one.name })) }, referenceAssetIds: [...lock, ...referenceAssetIds, ...extra, ...closeUps] };
  }
  return { provider: PROVIDER, model: model.id, prompt: canonicalPrompt(prompt), params: { ...params, ...SETTINGS }, referenceAssetIds };
}

/**
 * Somebody without a face yet came out as a live actor beside our people. Without a picture of the look on the kit,
 * they learn how things are made from somebody ALM knows, unless that one is in this scene and seen anyway. An earlier drawing that goes along is a face too.
 */
function knownFor(store: Reader, shot: Shot, { people, beats, onScreen = [] }: PromptSource, seenBefore: ReadonlySet<string>): string | undefined {
  const isMissing = uncastIn(store, beats).some((name) => !seenBefore.has(name)) || people.some((one) => !seenBefore.has(one.data.name) && pictureToDraw(store, one, shot.projectId) === undefined);
  const known = isMissing ? knownIn(store, kitOf(store, store.get("project", shot.projectId)?.data), shot.projectId) : undefined;
  return known && ![...people, ...onScreen.map(({ person }) => person)].some(({ id }) => id === known.person.id) ? known.assetId : undefined;
}

/** Whether these words put somebody in the picture. "Gail's chair" is there without Gail. */
const isNamed = (words: string, name: string): boolean => {
  const plain = plainWords(name);
  return plain.trim() !== "" && words.replaceAll(`${plain}s `, " ").includes(plain);
};

/** Everybody in the cast whom the drawing of this shot shows, also as a face on a screen. */
export const peopleShown = (store: Reader, shot: Shot, engine?: Engine): readonly EntityOf<"character">[] => {
  const { people, onScreen = [] } = sceneSource(store, shot, "", engine);
  return [...people, ...onScreen.map(({ person }) => person)];
};

/** Everybody in the drawing of this shot whom he hasn't said yes to. Until he has, it isn't drawn by itself. */
export const waitsFor = (store: Reader, shot: Shot): readonly EntityOf<"character">[] => peopleShown(store, shot).filter(({ data }) => data.stage === "mockup");

/** Everybody in the cast whom these words put in the picture. */
export function peopleNamed(store: Reader, projectId: string | null, text: string): EntityOf<"character">[] {
  const words = plainWords(text);
  return peopleHere(store, projectId).filter(({ data }) => isNamed(words, data.name));
}

/**
 * Everybody a scene shows: who speaks in it, who was put in one of its shots, and who its own words name. That is what its
 * first shot stands for. A further one that is drawn for nothing is only of its own lines, and of whoever is in it.
 */
function sceneSource(store: Reader, shot: Shot, said = "", engine: Engine = "free"): PromptSource {
  const source = promptSource(store, shot);
  const { scene } = source;
  if (!scene) return source;
  const shots = shotsOf(store, scene);
  if (engine === "free" && shots.findIndex(({ id }) => id === shot.id) > 0 && source.beats.length > 0) return { ...source, product: productIn(store, shot, source.beats, said) };
  const beats = beatsOf(store, scene);
  // Not its title, which only says what it is about: in "Lou records Teddy" nobody but Lou is there.
  const named = peopleNamed(store, shot.projectId, scene.data.action);
  const seen = shots.flatMap((one) => [...peopleIn(store, one), ...inCamera(store, one)]);
  // Out of the picture in one shot and in it in another, they are in the scene.
  const out = new Set(shots.flatMap(({ data }) => data.leftOutIds ?? []).filter((id) => !seen.some((one) => one.id === id)));
  const onScreen = onScreensIn(store, shots, beats);
  for (const { person } of onScreen) out.add(person.id);
  const people = [...new Set([...source.people, ...seen, ...castIn(store, beats), ...named])].filter(({ id }) => !out.has(id));
  const heardOnly = new Set(beats.filter((beat) => castIn(store, [beat]).some(({ id }) => out.has(id))).map(({ id }) => id));
  // ALM's own words put the camera on one speaker. That is right for a clip of them, and not for all of these.
  const isOurs = people.length + uncastIn(store, beats).length > 1 && isOurCamera(store, shot);
  return { ...source, isWholeScene: true, onScreen, ...whoIsWhere(store, shot.projectId, source.place, namesHere(store, people, beats)), shot: isOurs ? { ...shot, data: { ...shot.data, camera: "" } } : shot, beats, people, heardOnly, product: productIn(store, shot, beats, said) };
}

/** Whoever is in a drawing, by the name the script calls them, and the picture that says what they look like. */
function namesIn(store: Reader, shot: Shot): (Shown & { look?: string | undefined })[] {
  const source = sceneSource(store, shot);
  const people = source.people.map((one) => ({ id: one.id, name: one.data.name, look: pictureToDraw(store, one, shot.projectId) }));
  return [...people, ...uncastIn(store, source.beats).map((name) => ({ name }))];
}

const keyOf = ({ id, name }: Shown): string => id ?? plainWords(name);

/** Whose face was asked for on a screen in it. */
const onScreenIn = ({ params: { onScreen } }: Pick<Recipe, "params">): string[] => (Array.isArray(onScreen) ? onScreen.filter((id) => typeof id === "string") : []);

/** Who a drawing was asked to show. Its scene may have other people by now. A paid one doesn't say. */
function showsIn({ params: { shows } }: Pick<Recipe, "params">): Shown[] | undefined {
  if (!Array.isArray(shows)) return undefined;
  return shows.flatMap((one: unknown): Shown[] => {
    // The first drawings had only names.
    if (typeof one === "string") return [{ name: one }];
    if (typeof one !== "object" || one === null || !("name" in one) || typeof one.name !== "string") return [];
    return [{ name: one.name, ...("id" in one && typeof one.id === "string" && { id: one.id }) }];
  });
}

/**
 * Whether a drawing was made from what somebody looks like now. One from other words would bring back what he
 * corrected. Another name, or how somebody talks, changes nothing about a picture.
 */
const isOfNow = (recipe: Recipe, one: EntityOf<"character"> | undefined): boolean =>
  !one || (isBrought(recipe) ? hasApprovedFace(recipe, one) : characterWords(one.data).filter(({ key }) => key === "description" || key === "wardrobe").every(({ text }) => recipe.prompt.includes(text)));

/**
 * Whether a drawing came along with its film from another copy of the studio. Its cast had other words and pictures
 * there, so for everybody in it only a face counts that he approved here, and `knownFaces` are those he had approved
 * when it came.
 */
const isBrought = ({ params }: Pick<Recipe, "params">): boolean => params.brought === true;
function hasApprovedFace(recipe: Recipe, { data }: EntityOf<"character">): boolean {
  const approved = approvedViews(data);
  const known = Array.isArray(recipe.params.knownFaces) ? recipe.params.knownFaces : [];
  return approved.length === 0 || approved.some((id) => recipe.referenceAssetIds.includes(id) || known.includes(id));
}

/** The same for a place, and for the seats of those the drawing shows. */
function isPlaceOfNow(store: Reader, film: string | null, recipe: Recipe, place: EntityOf<"set"> | undefined): boolean {
  if (!place) return true;
  const here = (showsIn(recipe) ?? []).flatMap(({ id, name }) => [name, store.get("character", id)?.data.name ?? name]);
  const wordsOf = (about: object): string[] => setWords({ ...place.data, ...about, name: "", seating: "" }).map(({ text }) => text);
  const isIn = (text: string): boolean => recipe.prompt.includes(text);
  // Older drawings were told everything, also about somebody who wasn't there.
  return (wordsOf({}).every(isIn) || wordsOf(aboutPlace(store, film, place, here)).every(isIn)) && seatListOf(store, film, place, here).every(isIn);
}

/** The close-ups of the look that went along. They are the last ones. */
const closeUpsIn = ({ params: { look }, referenceAssetIds }: Recipe): string[] => (typeof look === "number" && look > 0 ? referenceAssetIds.slice(-look) : []);
/**
 * The pictures of the look that a drawing needs. Faces and a place that have their own picture show how they are
 * made, and somebody from the look would only sit down among them. While just the place has none, they are for that.
 */
function lookFor(store: Reader, shot: Shot): { closeUps: string[]; isForPlace: boolean } {
  const people = namesIn(store, shot);
  const place = placeOf(store, shot);
  const isForPlace = people.every(({ look }) => look) && place !== undefined && !placePicture(store, place);
  const isNeeded = isForPlace || people.some(({ look }) => !look) || (people.length === 0 && !place);
  return { closeUps: isNeeded ? lookPictures(store, shot.projectId) : [], isForPlace };
}
/**
 * Whether a drawing has the look by the same pictures as now. From an older one, the old faces would come back.
 * Without any on the kit, or when it needs none, there is nothing to hold it against.
 */
function isLookOfNow(store: Reader, shot: Shot, recipe: Recipe): boolean {
  const now = lookFor(store, shot).closeUps;
  return isBrought(recipe) || now.length === 0 || closeUpsIn(recipe).join() === now.join();
}

/** The same for the product in it, or an old radio comes back in every hand. */
const hasProductOfNow = (recipe: Recipe, product: PromptSource["product"]): boolean =>
  !product || (recipe.prompt.includes(product.text) && (!product.pictureId || engineOf(recipe) === "paid" || recipe.referenceAssetIds.includes(product.pictureId)));

/** The take of a drawing he asked for that the studio has not made yet. Only his own device knows of one. */
type Asked = (shot: Shot) => string | undefined;

/** Where a drawing was made, also when its scene has moved since. One from before places has none. */
const placeIn = ({ params: { setId } }: Pick<Recipe, "params">): string | undefined => (typeof setId === "string" ? setId : undefined);

/** Whether he blocked this, or anything or anybody it was made from. */
function isBlocked(store: Reader, id: string | undefined, seen: ReadonlySet<string> = new Set()): boolean {
  if (id === undefined || seen.has(id)) return false;
  if (store.get("character", id)?.data.likeness === "blocked") return true;
  const asset = store.get("asset", id)?.data;
  return asset?.rights === "blocked" || (asset?.madeFrom ?? []).some((each) => isBlocked(store, each, new Set([...seen, id])));
}

/**
 * Whether a drawing stays here, so no other one may be drawn from it. Somebody he blocked is still in it after
 * they were written out of its scene. The studio checks the same, and refuses a drawing that names one of these.
 */
function staysHere(store: Reader, shot: Shot, { data: { assetId, recipe } }: Take): boolean {
  const people = [...shot.data.characterIds, ...castIn(store, coveredBeats(store, shot)).map(({ id }) => id), ...(showsIn(recipe) ?? []).map(({ id }) => id), ...onScreenIn(recipe)];
  return [assetId, ...recipe.referenceAssetIds, ...people].some((id) => isBlocked(store, id));
}

/** What to call the picture of a shot. */
function pictureName(store: Reader, shot: Shot): string {
  const at = scenesOf(store, shot.projectId ?? "").findIndex(({ id }) => id === shot.data.sceneId);
  return store.get("scene", shot.data.sceneId)?.data.title.trim() || `Scene ${at + 1}`;
}

/** The scenes whose picture this one would have been drawn from, had he not blocked it. */
export const leftOutOf = ({ params: { leftOut } }: Pick<Recipe, "params">): string[] => (Array.isArray(leftOut) ? leftOut.filter((one) => typeof one === "string") : []);

type Now = { takeId: string; shows?: Shown[]; setId: string | undefined; staysHere?: boolean };

/** The drawing a shot has, or else the one on its way, which later scenes can wait for as well, and who and where it still shows as they are. */
function drawingNow(store: Reader, shot: Shot, asked: Asked): Now | undefined {
  const takes = takesOf(store, shot);
  const done = takes.findLast((take) => isDrawing(store, take) && ["ready", "picked"].includes(take.data.status));
  const coming = takes.findLast((take) => isForDrawing(take.data) && take.data.status === "waiting");
  // For one that stays here, the next one of that scene is as good.
  const take = [done, coming].find((one) => one && !staysHere(store, shot, one));
  const next = take ? undefined : asked(shot);
  if (next !== undefined) return { takeId: next, setId: placeOf(store, shot)?.id };
  const known = take ?? done;
  if (known) {
    const { recipe } = known.data;
    const setId = placeIn(recipe);
    if (!isLookOfNow(store, shot, recipe)) return { takeId: known.id, staysHere: !take, shows: [], setId: undefined };
    return { takeId: known.id, staysHere: !take, shows: (showsIn(recipe) ?? namesIn(store, shot)).filter(({ id }) => isOfNow(recipe, store.get("character", id))), setId: isPlaceOfNow(store, shot.projectId, recipe, store.get("set", setId)) && hasProductOfNow(recipe, sceneSource(store, shot).product) ? setId : undefined };
  }
  return undefined;
}

/** Two are enough to remember a place and somebody by, and more would drown out the words. */
const MOST_EARLIER = 2;

/**
 * One free drawing for each shot, in story order. The first drawing of somebody goes along to every later
 * one they are in, unless their sheet shows what they look like. The picture of a place goes along to every
 * drawing there. Without one its first drawing does, and before there is any, the worker draws the place empty.
 * A drawing that stays here is passed over for the next best, and `leftOut` says which one that was. `note` is
 * what he said and drew about the picture before. It stays with the one that comes of it. A still of a set in 3D, or a
 * further one of its scene, follows the first of them instead, one after the other. See `chain.ts`. One that can't be drawn
 * yet is left out, and `whyHeld` says why.
 */
export function freeDrawings(store: Reader, projectId: string, shots: readonly Shot[], takeIds: readonly string[], asked: Asked = () => undefined, note?: Wish | ((shot: Shot) => Wish | undefined)): Drawing[] {
  const first = new Map<string, string>();
  const firstThere = new Map<string, string>();
  const order = new Map(shotsInOrder(store, projectId).map(({ id }, index) => [id, index]));
  /** Where in the film each of these takes is. */
  const placeOfTake = new Map<string, number>();
  const remember = (shot: Shot, takeId: string, setId: string | undefined, shows: readonly Shown[] = namesIn(store, shot)) => {
    placeOfTake.set(takeId, order.get(shot.id) ?? 0);
    if (setId && !firstThere.has(setId)) firstThere.set(setId, takeId);
    for (const one of shows) if (!first.has(keyOf(one))) first.set(keyOf(one), takeId);
  };
  const kept = new Map<string, string>();
  const again = new Set(shots.map(({ id }) => id));
  // Whoever has nothing to follow isn't drawn, and nobody follows them. In the order of the film, so the first one is known first.
  for (const shot of shotsInOrder(store, projectId)) if (again.has(shot.id) && whyHeld(store, shot, asked, again) !== undefined) again.delete(shot.id);
  for (const shot of shotsInOrder(store, projectId)) {
    const drawing = again.has(shot.id) ? undefined : drawingNow(store, shot, asked);
    if (!drawing?.staysHere) {
      if (drawing) remember(shot, drawing.takeId, drawing.setId, drawing.shows);
      continue;
    }
    // Only where it would have been the first.
    const keys = [...(drawing.setId && !firstThere.has(drawing.setId) ? [drawing.setId] : []), ...(drawing.shows ?? []).map(keyOf).filter((key) => !first.has(key))];
    for (const key of keys) if (!kept.has(key)) kept.set(key, pictureName(store, shot));
  }
  const wanted = new Map(shots.flatMap(({ id }, index) => (again.has(id) ? [[id, takeIds[index]] as const] : [])));
  const coming = comingIn(store, asked, ({ id }) => wanted.get(id));
  /**
   * Whom and what a still takes from the first one of its set, and from one more for whoever isn't in that one. Somebody
   * with a picture of their own is known from that. More than these two would drown out the words.
   */
  const linksOf = (shot: Shot, { master, before }: Place): Pick<Chain, "master" | "hero"> => {
    if (!master) return {};
    const isComing = coming(master.shot) === master.takeId;
    const there = new Set((isComing ? namesIn(store, master.shot) : (drawingNow(store, master.shot, asked)?.shows ?? [])).map(keyOf));
    const faceless = namesIn(store, shot).filter(({ look }) => !look);
    const others = new Map<string, Shown[]>();
    for (const one of faceless) {
      const takeId = there.has(keyOf(one)) ? undefined : first.get(keyOf(one));
      // One that comes later in the film follows this one, so this one can't follow it.
      if (takeId !== undefined && (placeOfTake.get(takeId) ?? Infinity) < (order.get(shot.id) ?? 0)) others.set(takeId, [...(others.get(takeId) ?? []), one]);
    }
    const [hero] = [...others].sort(([, one], [, other]) => other.length - one.length);
    // With a picture of its own on the kit, nobody has to look for the product on an earlier still.
    const { product } = sceneSource(store, shot);
    const productOn = product && !product.pictureId ? before.find((one) => sceneSource(store, one.shot).product?.name === product.name)?.takeId : undefined;
    const linkTo = (id: string, names: readonly Shown[]): Link => ({ takeId: id, shows: names.map(({ name }) => name), ...(product && productOn === id && { product: product.name }) });
    const heroId = hero?.[0] ?? (productOn === master.takeId ? undefined : productOn);
    return { master: linkTo(master.takeId, faceless.filter((one) => there.has(keyOf(one)))), ...(heroId !== undefined && { hero: linkTo(heroId, hero?.[1] ?? []) }) };
  };
  return shots.flatMap((shot, index) => {
    const takeId = takeIds[index];
    if (!takeId || !again.has(shot.id)) return [];
    const shotNote = typeof note === "function" ? note(shot) : note;
    const said = shotNote && listOf(shotNote);
    const inSet = placeInSet(store, shot, coming, (one, take) => !staysHere(store, one, take), again);
    const place = placeOf(store, shot);
    const hasPicture = place !== undefined && placePicture(store, place) !== undefined;
    const there = place && !hasPicture ? firstThere.get(place.id) : undefined;
    const empty = place && !hasPicture && canBeDrawnEmpty(place) ? emptySetWords(store, place) : undefined;
    // The place comes first, so there is always room for it.
    const shows = new Map<string, string[]>(there ? [[there, []]] : []);
    const leftOut = new Set<string | undefined>([place && !hasPicture ? kept.get(place.id) : undefined]);
    for (const one of namesIn(store, shot)) {
      // A face never comes from a drawing when there is a picture of it. It would change a little with each one.
      if (one.look) continue;
      leftOut.add(kept.get(keyOf(one)));
      const seen = first.get(keyOf(one));
      if (seen) shows.set(seen, [...(shows.get(seen) ?? []), one.name]);
    }
    remember(shot, takeId, place?.id);
    // The film shows this one until the new one is there.
    const over = takeInFilm(store, shot);
    const withOver = (recipe: Recipe): Drawing => ({ shotId: shot.id, takeId, recipe: over && isDrawing(store, over) && !staysHere(store, shot, over) ? { ...recipe, params: { ...recipe.params, over: over.id } } : recipe });
    const missing = [...leftOut].filter((name) => name !== undefined);
    if (inSet) {
      const { still, keyframe, follows } = inSet;
      const chain: Chain = { still, ...(keyframe && { keyframe: { frame: keyframe.frame, mark: keyframe.mark } }), ...linksOf(shot, inSet), ...(follows && { follows }) };
      const plain = stillRecipe(store, shot, "free", [], said, { chain, keyframeId: keyframe?.assetId });
      return [withOver({ ...plain, params: { ...plain.params, ...(missing.length > 0 && { leftOut: missing }), ...(shotNote && { note: shotNote }) } })];
    }
    const after = [...shows].slice(0, MOST_EARLIER).map(([id, names]): Earlier => ({ takeId: id, shows: names, ...(id === there && { place: place?.data.name || "the place" }) }));
    const plain = stillRecipe(store, shot, "free", after, said);
    const recipe = { ...plain, params: { ...plain.params, ...(empty && { empty }), ...(missing.length > 0 && { leftOut: missing }), ...(shotNote && { note: shotNote }) } };
    return [withOver(recipe)];
  });
}

/** Whether other stills can be drawn from the one that a shot has. */
export const hasUsableStill = (store: Reader, shot: Shot): boolean => {
  const still = stillOf(store, shot);
  return still !== undefined && !staysHere(store, shot, still);
};

/**
 * Why a still can't be drawn yet, in a sentence with what to do first, or nothing when it can. It is never drawn without
 * what it has to follow, because then it would show another room. `together` are asked for in the same moment.
 */
export function whyHeld(store: Reader, shot: Shot, asked: Asked = () => undefined, together: ReadonlySet<string> = new Set()): string | undefined {
  const place = placeInSet(store, shot, comingIn(store, asked, (one) => (together.has(one.id) ? one.id : undefined)), (one, take) => !staysHere(store, one, take), together);
  if (!place?.lacks) return undefined;
  const still = `Still ${place.still}`;
  if (place.lacks === "frame") {
    return stagedFrame(store, shot) ? `The frame in 3D of ${still} has a picture in it that isn’t cleared, so nothing is drawn from it. Clear that picture, or take it out of the shot, and film it again.` : `${still} has no frame in 3D to be drawn from. Film its scene in 3D again first.`;
  }
  const [first] = chainOf(store, shot);
  const home = store.get("scene", first?.data.sceneId);
  const where = home && home.id !== shot.data.sceneId && home.data.title.trim() ? ` of “${home.data.title.trim()}”` : "";
  const people = first ? waitsFor(store, first).map(({ data }) => data.name).join(" and ") : "";
  const next = isLocked(home) ? "Its scene is approved, so set that to Revise and draw it first." : people ? `It waits for your yes to ${people}.` : "Draw that one first.";
  return `${still} is drawn after Still 1${where}, which ${first && stillOf(store, first) ? "is blocked" : "isn’t there"}. ${next}`;
}

/** Which take a shot is about to get. */
const comingIn = (store: Reader, asked: Asked, wanted: Asked): Asked => (one) => {
  const waiting = stillComing(store, one);
  return wanted(one) ?? asked(one) ?? (waiting && !staysHere(store, one, waiting) ? waiting.id : undefined);
};

export type Drawing = { shotId: string; takeId: string; recipe: Recipe };

/** What he said and drew when a drawing was asked for. */
const noteIn = ({ params: { note } }: Pick<Recipe, "params">): Wish | undefined => wish.safeParse(note).data;
export const wishIn = ({ data }: Take): Wish | undefined => noteIn(data.recipe);
const saidIn = (recipe: Pick<Recipe, "params">): string => {
  const note = noteIn(recipe);
  return note ? listOf(note) : "";
};

/**
 * A drawing that changes the one that is up, instead of starting over. That one goes along, so the people,
 * the place and the light stay, and `change` says what has to be different. `was` is the film it was drawn
 * for. Whoever was in it is known from it. A look of the film, of the place, of the product or of somebody in it
 * that has changed since would come back with it, so then the scene is drawn from its words. So it is when
 * that one stays here, or when it was drawn before the still or the frame in 3D that this one follows: nobody can keep the
 * old room and match the new one. What he says about the product himself is the change, and no reason to start over.
 */
export function drawnFrom(was: Reader, shot: Shot, take: Take, change: string, drawing: Drawing): Drawing {
  if (staysHere(was, shot, take)) {
    const leftOut = [...new Set([pictureName(was, shot), ...leftOutOf(drawing.recipe)])];
    return { ...drawing, recipe: { ...drawing.recipe, params: { ...drawing.recipe.params, leftOut } } };
  }
  const { after = [], empty, leftOut, ...params } = drawing.recipe.params as { after?: Earlier[]; empty?: string; leftOut?: string[] };
  const recipe = { ...drawing.recipe, params: { ...drawing.recipe.params, over: take.id } };
  const look = promptSource(was, shot).look?.text.trim();
  if ((look && !take.data.recipe.prompt.startsWith(look)) || !isLookOfNow(was, shot, take.data.recipe) || staleStill(was, shot, take) !== undefined) return { ...drawing, recipe };
  const hasMoved = placeIn(take.data.recipe) !== placeIn(drawing.recipe);
  if (!hasMoved && !hasRoomOfNow(was, take, was.get("set", placeIn(take.data.recipe)))) return { ...drawing, recipe };
  if (!hasMoved && !isPlaceOfNow(was, shot.projectId, take.data.recipe, was.get("set", placeIn(take.data.recipe)))) return { ...drawing, recipe };
  const said = saidIn(drawing.recipe);
  const { product } = sceneSource(was, shot, said);
  if (hasNewFace(was, shot, take, drawing) || !(hasProductOfNow(take.data.recipe, product) || namesProduct(said, product?.name ?? ""))) return { ...drawing, recipe };
  const known = new Set((showsIn(take.data.recipe) ?? namesIn(was, shot)).map(({ name }) => plainWords(name)));
  // That picture has the place too, unless the scene has moved since.
  const strangers = after.map(({ takeId, shows, place }): Earlier => ({ takeId, shows: shows.filter((name) => !known.has(plainWords(name))), ...(hasMoved && place !== undefined && { place }) }))
    .filter(({ shows, place }) => shows.length > 0 || place !== undefined);
  const isMissed = leftOut && (hasMoved || (showsIn(drawing.recipe) ?? []).some(({ name }) => !known.has(plainWords(name))));
  return { ...drawing, recipe: { ...recipe, params: { ...params, over: take.id, ...(hasMoved && empty && { empty }), ...(isMissed && { leftOut }), ...(strangers.length > 0 && { after: strangers }), from: { takeId: take.id, change } } } };
}

/** Whether somebody who was in a drawing and still is in its scene looks different by now: in his words, or in the picture that goes along. */
function hasNewFace(was: Reader, shot: Shot, { data: { recipe } }: Take, drawing: Drawing): boolean {
  const known = new Set((showsIn(recipe) ?? namesIn(was, shot)).map(keyOf));
  if (isBrought(recipe)) return namesIn(was, shot).some((one) => known.has(keyOf(one)) && !isOfNow(recipe, was.get("character", one.id)));
  // A face on a screen, too: that frame would keep whoever is on it.
  const onScreen = onScreenIn(drawing.recipe).map((id) => was.get("character", id)).map((one) => one && pictureToDraw(was, one, shot.projectId));
  if (engineOf(recipe) === "free" && onScreen.some((look) => look !== undefined && !recipe.referenceAssetIds.includes(look))) return true;
  return namesIn(was, shot).filter((one) => known.has(keyOf(one))).some(({ id, look }) => {
    const isSent = look !== undefined && drawing.recipe.referenceAssetIds.includes(look);
    // The paid one goes by other pictures.
    return !isOfNow(recipe, was.get("character", id)) || (engineOf(recipe) === "free" && isSent && !recipe.referenceAssetIds.includes(look));
  });
}

/** What a drawing was made from besides its recipe's pictures. The worker drew the empty set after the recipe was written. */
const alsoFrom = (store: Reader, { data }: Take): readonly string[] => store.get("asset", data.assetId)?.data.madeFrom ?? [];

/** Whether a drawing was made with the picture its place has now, or the place has none. */
function hasRoomOfNow(store: Reader, take: Take, place: EntityOf<"set"> | undefined): boolean {
  const room = place && placePicture(store, place);
  return !room || engineOf(take.data.recipe) === "paid" || take.data.recipe.referenceAssetIds.includes(room) || alsoFrom(store, take).includes(room);
}

/** The words of a drawing with a break around each part, so that "Rain" isn't found in "Rain and snow". */
const partsOf = ({ prompt }: Pick<Recipe, "prompt">): string => `\n\n${prompt}\n\n`;
const hasPart = (recipe: Recipe, words: string): boolean => words === "" || partsOf(recipe).includes(`\n\n${words}\n\n`);

/** The same for what somebody looks like. How they move comes with the rest of them, after his yes, and makes no picture of them old. */
function hasWordsOf(recipe: Recipe, { data }: EntityOf<"character">): boolean {
  const looks = promptText(characterWords({ ...data, mannerisms: "" }));
  return hasPart(recipe, looks) || partsOf(recipe).includes(`\n\n${looks} ${MANNERISMS}:`);
}

/** Whether a drawing shows the same people as its scene has now, by who they are and not by what they are called. */
function hasSamePeople(store: Reader, shot: Shot, recipe: Recipe): boolean {
  const shows = showsIn(recipe);
  const all = (some: readonly Shown[]) => some.map(keyOf).toSorted().join();
  return !shows || all(shows) === all(namesIn(store, shot));
}

/**
 * Whether what a drawing shows has changed since: the scene, the camera, who is in it, the place, the product or
 * the look. Only his own words count. What ALM says around them changes with a release, and his scene doesn't.
 */
export function isOldDrawing(store: Reader, shot: Shot, take: Take): boolean {
  const { recipe } = take.data;
  const all = sceneSource(store, shot, saidIn(recipe), engineOf(recipe));
  const source = Array.isArray(recipe.params.onScreen) ? all : { ...all, onScreen: [] };
  const { place, product } = source;
  const now = stillRecipe(store, shot, engineOf(recipe), [], saidIn(recipe));
  // One he says yes to is the same picture it was drawn with. The close-ups have a rule of their own.
  const room = place && placePicture(store, place);
  // One from before faces on a screen went along isn't old because of them.
  const unasked = new Set(Array.isArray(recipe.params.onScreen) ? [] : (all.onScreen ?? []).map(({ person }) => pictureToDraw(store, person, shot.projectId)));
  const others = (one: Recipe) => one.referenceAssetIds.slice(0, one.referenceAssetIds.length - closeUpsIn(one).length).filter((id) => id !== room && id !== lockIn(one) && !unasked.has(id)).join();
  const { name, description, notes } = place?.data ?? { name: "", description: "", notes: "" };
  // An older one was told everything about the place, and a newer one nothing about whoever isn't there.
  const hasPlace = [{ description, notes }, source.about ?? { description, notes }].some((about) => {
    const where = promptText(setWords({ name, ...about }));
    return where === "" || hasPart(recipe, where) || partsOf(recipe).includes(`\n\n${where} ${SEATS}`);
  });
  const isSameCast = isBrought(recipe) ? source.people.every((one) => isOfNow(recipe, one)) : others(now) === others(recipe) && source.people.every((one) => hasWordsOf(recipe, one));
  const same = isSameCast && [...lookWords(source).map(({ text }) => text), whatWeSee(source), ...cameraWords(source)].every((words) => hasPart(recipe, words));
  return !same || !hasPlace || !isPlaceOfNow(store, shot.projectId, recipe, place) || (placeIn(recipe) !== undefined && placeIn(recipe) !== place?.id)
    || !hasSamePeople(store, shot, recipe) || !hasProductOfNow(recipe, product)
    // The paid one goes without the pictures of the look.
    || (engineOf(recipe) === "free" && !isLookOfNow(store, shot, recipe))
    // What it follows shows the place, and is old once that one changes.
    || (!chainIn(recipe)?.master && !hasRoomOfNow(store, take, place)) || isBehind(store, shot, take);
}

/** Whether a still was drawn before something it follows changed. One from before there was anything to follow is no older for it. */
function isBehind(store: Reader, shot: Shot, take: Take): boolean {
  const stale = chainIn(take.data.recipe) && staleStill(store, shot, take);
  return stale !== undefined && stale !== "loose";
}

/** A talk shows its headings. */
export const isDrawable = (store: Reader, projectId: string | null): boolean => {
  const project = store.get("project", projectId)?.data;
  return project !== undefined && project.type !== "presentation";
};

/** Whether there is something to see in a scene that he hasn't approved. Words on a black card are their own picture. */
export function hasPictureInIt(store: Reader, scene: Scene): boolean {
  if (isLocked(scene) || cardWords(store, scene) !== undefined) return false;
  return scene.data.action.trim() !== "" || beatsOf(store, scene).some(({ data }) => data.line.trim() || data.action.trim());
}

/** The drawing a scene shows, if that is what it shows. */
export function drawingOf(store: Reader, scene: Scene): { shot: Shot; take: Take } | undefined {
  const take = store.get("take", timesOf(store, scene.projectId ?? "").opensOn.get(scene.id));
  const shot = store.get("shot", take?.data.shotId);
  return take && shot && isDrawing(store, take) ? { shot, take } : undefined;
}

/** The same, unless it shows another way this scene could go. That one waits for its way to come back. */
export function ownDrawingOf(store: Reader, scene: Scene): { shot: Shot; take: Take } | undefined {
  const shown = drawingOf(store, scene);
  return scene.data.ways?.some(({ takeId }) => takeId !== undefined && takeId === shown?.take.id) ? undefined : shown;
}

/** Whether a scene has something to show: a drawing, footage or a picture of his own. */
export const hasPicture = (store: Reader, scene: Scene): boolean =>
  timesOf(store, scene.projectId ?? "").opensOn.has(scene.id) || Boolean(scene.data.frameAssetId ?? scene.data.source) || beatsOf(store, scene).some(({ data }) => data.frameAssetId);

/**
 * The next scene of a run that has no picture and nobody is drawing, by its first shot. One that this run
 * tried already isn't tried again, or a scene that no tool wants to draw would never end. `refused` are the
 * shots that may not be drawn at all, such as those with somebody he blocked. One with somebody new waits for his yes, and
 * a still of a set for the first one.
 * With `only`, no other scene has its turn.
 */
export function nextToDraw(store: Reader, projectId: string, run: string, refused?: ReadonlySet<string>, only?: ReadonlySet<string>): Shot | undefined {
  if (!isDrawable(store, projectId)) return undefined;
  return scenesOf(store, projectId).flatMap((scene) => {
    const [shot] = only && !only.has(scene.id) ? [] : shotsOf(store, scene);
    if (!shot || refused?.has(shot.id) || hasPicture(store, scene) || !hasPictureInIt(store, scene) || waitsFor(store, shot).length > 0 || whyHeld(store, shot) !== undefined) return [];
    const isTried = takesOf(store, shot).some(({ data }) => data.status === "waiting" || store.get("job", data.jobId)?.data.input.run === run);
    return isTried ? [] : [shot];
  })[0];
}
