import { posterOf } from "../media";
import type { Recipe } from "../protocol";
import { same, type Store } from "../store";
import type { Shot } from "../story/read";
import { beatTimes, clipMaterials, partOfScene, previsFor, stillsByBeat, tagsOf } from "./follow";
import { framingsOf } from "./guide";
import { type Model, type Materials, modelNamed, type Role, roleOf, savedFor, settingsFor, suggest, type Suggestion } from "./models/models";
import { composePrompt, type Guide, linesToSay, type PromptSource, videoGuardrailFor } from "./prompt";
import { coveredBeats, faceName, facesIn, pictureOf, promptSource, shotFrames } from "./read";
import { type Outgoing, sanitizePrompt } from "./sanitize";

/** The model that will make a shot, and why. No reason means he chose it. */
export function modelFor(store: Store, shot: Shot): { model: Model; why?: string } {
  const chosen = modelNamed(shot.data.model);
  return chosen ? { model: chosen } : suggested(store, shot);
}

export function suggested(store: Store, shot: Shot): Suggestion {
  const materials = clipMaterials(store, shot);
  const hasMove = !materials.previs && coveredBeats(store, shot).some(({ data }) => data.move);
  return suggest({ seconds: secondsOf(store, shot) }, { ...materials, end: hasMove ? materials.start : undefined });
}

export const secondsOf = (store: Store, shot: Shot): number => shotFrames(store, shot) / (store.get("project", shot.projectId)?.data.fps ?? 24);

/** Exactly what will be priced and sent. A camera move he drew becomes the first and last picture of the clip. */
export async function recipeFor(store: Store, shot: Shot): Promise<Recipe> {
  const framings = hasCutPictures(store, shot) ? await framingsOf(store, shot) : undefined;
  return recipeWith(store, shot, { ...clipMaterials(store, shot), ...framings });
}

/** The same without waiting for pictures, to notice when something in it changes. */
export const recipeKey = (store: Store, shot: Shot): string =>
  JSON.stringify([recipeWith(store, shot, clipMaterials(store, shot)), coveredBeats(store, shot).map(({ data }) => data.move)]);

/** What the words of a clip are made from, as `recipeFor` sends them. The page shows and compares the same. */
export function clipSource(store: Store, shot: Shot, settings: Pick<Recipe, "params" | "referenceAssetIds"> = settingsNow(store, shot)): PromptSource {
  const roles = (settings.params.roles ?? {}) as Record<string, string>;
  const isPictured = (id: string | undefined) => id !== undefined && roleOf(roles[id]) === "image_references" && Object.values(roles).some((use) => roleOf(use) === "start_image");
  const guide = guideFor(store, shot, settings);
  // They are told apart by number once a still can come before them.
  const pictured = guide && guide.people.length > 0 ? [] : facesIn(store, shot).flatMap(({ person, where }) => (isPictured(pictureOf(store, person, shot.projectId)) ? [faceName(person, where)] : []));
  const base: PromptSource = { ...promptSource(store, shot), pictured, ...(guide && { guide }) };
  const videoGuardrail = modelFor(store, shot).model.makes === "video" ? videoGuardrailFor(base, settings.params.generate_audio !== false) : "";
  return { ...base, ...(videoGuardrail && { videoGuardrail }) };
}

/** What each file that goes out is there for, by its number. Only for a model that gets a clip to follow. */
function guideFor(store: Store, shot: Shot, { params, referenceAssetIds }: Pick<Recipe, "params" | "referenceAssetIds">): Guide | undefined {
  const roles = (params.roles ?? {}) as Record<string, string>;
  const files = referenceAssetIds.map((id) => ({ id, role: roleOf(roles[id]) }));
  const clips = files.filter(({ role }) => role === "video_references").map(({ id }) => id);
  if (clips.length === 0) return undefined;
  const tags = tagsOf(files);
  const tagged = (ids: readonly string[]): string[] => ids.flatMap((id) => tags.get(id) ?? []);
  const previs = previsFor(store, shot);
  const staging = previs === undefined ? undefined : tags.get(previs);
  const isByNumber = staging !== undefined || !files.some(({ role }) => role === "start_image");
  const stills = stillsByBeat(store, shot);
  const people = facesIn(store, shot).flatMap(({ person, where }) => {
    const id = pictureOf(store, person, shot.projectId);
    const tag = id !== undefined && roleOf(roles[id]) === "image_references" ? tags.get(id) : undefined;
    return tag ? [{ tag, name: faceName(person, where) }] : [];
  });
  return {
    staging: staging === undefined ? undefined : { tag: staging, part: partOfScene(store, shot) },
    // Without the shot in 3D nothing says that a line comes at a certain moment.
    beats: isByNumber ? new Map([...beatTimes(store, shot)].map(([id, time]) => [id, { still: tags.get(stills.get(id) ?? ""), ...(staging !== undefined && { time }) }])) : new Map(),
    people: isByNumber ? people : [],
    place: isByNumber ? tagged(clipMaterials(store, shot).places)[0] : undefined,
    clips: tagged(clips.filter((id) => id !== previs)),
  };
}

/** The words of a clip as they would go out now, and what ALM put another way in them for the filter of whoever makes it. */
export function clipWords(store: Store, shot: Shot): Outgoing {
  const { model } = modelFor(store, shot);
  return wordsFor(clipSource(store, shot), model);
}

const wordsFor = (source: PromptSource, { provider }: Model): Outgoing => sanitizePrompt(composePrompt(source), provider, linesToSay(source).map(({ text }) => text));

/** Whether a price for this shot cuts the first and the last picture of a camera move out of its drawing. */
export function hasCutPictures(store: Store, shot: Shot): boolean {
  const { model } = modelFor(store, shot);
  return model.makes === "video" && model.accepts.start_image !== undefined && previsFor(store, shot) === undefined && clipMaterials(store, shot).start !== undefined && coveredBeats(store, shot).some(({ data }) => data.move);
}

/** A move ends on a picture that is cut from the drawing only when it is priced. Until then its name is enough. */
const materialsNow = (store: Store, shot: Shot): Materials => ({ ...clipMaterials(store, shot), ...(hasCutPictures(store, shot) && { end: "end" }) });
const settingsNow = (store: Store, shot: Shot): Pick<Recipe, "params" | "referenceAssetIds"> => {
  const { model } = modelFor(store, shot);
  const aspect = store.get("project", shot.projectId)?.data.aspect ?? "16:9";
  const settings = settingsFor(model, secondsOf(store, shot), aspect, materialsNow(store, shot));
  return { ...settings, params: { ...settings.params, ...savedFor(model, shot.data.params) } };
};

/**
 * Whether this is what a price for the shot would be asked for now. Pictures that are cut for a camera move are files
 * of their own with every cut, so of those it only compares what they are for and where they come.
 */
export function isRecipeOfNow(store: Store, shot: Shot, recipe: Recipe): boolean {
  const isCut = hasCutPictures(store, shot);
  const factsOf = ({ provider, model, prompt, params: { roles = {}, ...params }, referenceAssetIds }: Recipe) => {
    // They go out one after the other, and the first picture of two isn't the second. So their order counts too.
    const files = referenceAssetIds.map((id) => {
      const use = (roles as Record<string, unknown>)[id];
      const isCutOut = isCut && ["start_image", "end_image"].includes(roleOf(use) ?? "");
      return [use, isCutOut ? undefined : id];
    });
    return { provider, model, prompt, params, files };
  };
  return same(factsOf(recipe), factsOf(recipeWith(store, shot, materialsNow(store, shot))));
}

/** What a price for this shot would be asked for now, without waiting for the pictures of a camera move. */
export const recipeNow = (store: Store, shot: Shot): Recipe => recipeWith(store, shot, materialsNow(store, shot));

/** One file that goes out: what it is for, its name, and its picture if it has one. */
export type Outbound = { id: string; role: Role | undefined; name: string; poster: string | null };

/** The files of a recipe in the order they go out. A shot says what the pictures of a camera move will be cut from. */
export function outboundOf(store: Store, { referenceAssetIds: ids, params }: Pick<Recipe, "referenceAssetIds" | "params">, shot?: Shot): Outbound[] {
  const roles = (params.roles ?? {}) as Record<string, unknown>;
  const start = shot && clipMaterials(store, shot).start;
  const isMoving = ids.includes("end");
  return ids.map((id) => {
    const asset = store.get("asset", id === "end" ? start : id);
    const name = asset?.data.name ?? "a file";
    const when = !isMoving ? "" : id === "end" ? " as the camera ends" : id === start ? " as the camera starts" : "";
    return { id, role: roleOf(roles[id]), name: name + when, poster: asset ? posterOf(asset.data) : null };
  });
}

/** The files that a price for this shot would send, by name. A camera move makes two of the first picture. */
export const filesToSend = (store: Store, shot: Shot): string[] => outboundOf(store, recipeNow(store, shot), shot).map(({ name }) => name);

/** The clips he put with a shot, and the shot in 3D, that its model has no use for. They stay here. */
export function clipsLeftOut(store: Store, shot: Shot): string[] {
  const { previs, videos = [] } = clipMaterials(store, shot);
  const sent = new Set(settingsNow(store, shot).referenceAssetIds);
  return [...(previs ? [previs] : []), ...videos].filter((id) => !sent.has(id)).map((id) => store.get("asset", id)?.data.name ?? "a clip");
}

function recipeWith(store: Store, shot: Shot, materials: Materials): Recipe {
  const { model } = modelFor(store, shot);
  const aspect = store.get("project", shot.projectId)?.data.aspect ?? "16:9";
  const settings = settingsFor(model, secondsOf(store, shot), aspect, materials);
  const params = { ...settings.params, ...savedFor(model, shot.data.params) };
  const { referenceAssetIds } = settings;
  const source = clipSource(store, shot, { params, referenceAssetIds });
  return {
    provider: model.provider,
    model: model.id,
    // What the script says stays as it is. This is what goes out, and what he reads before he says yes.
    prompt: wordsFor(source, model).prompt,
    params,
    referenceAssetIds,
    // Written down now, because the script can change after the take is made. What a prompt of his own asks for, only he knows.
    ...(model.makes === "video" && !shot.data.prompt && { lines: linesToSay(source) }),
  };
}
