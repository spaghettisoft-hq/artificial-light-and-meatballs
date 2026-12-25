import type { Recipe } from "../protocol";
import { same, type Store } from "../store";
import type { Shot } from "../story/read";
import { framingsOf } from "./guide";
import { type Model, type Materials, modelNamed, savedFor, settingsFor, suggest, type Suggestion } from "./models/models";
import { composePrompt, linesToSay, type PromptSource } from "./prompt";
import { coveredBeats, faceName, facesIn, materialsOf, pictureOf, promptSource, shotFrames } from "./read";

/** The model that will make a shot, and why. No reason means he chose it. */
export function modelFor(store: Store, shot: Shot): { model: Model; why?: string } {
  const chosen = modelNamed(shot.data.model);
  return chosen ? { model: chosen } : suggested(store, shot);
}

export function suggested(store: Store, shot: Shot): Suggestion {
  const hasMove = coveredBeats(store, shot).some(({ data }) => data.move);
  const materials = materialsOf(store, shot);
  return suggest({ seconds: secondsOf(store, shot) }, { ...materials, end: hasMove ? materials.start : undefined });
}

export const secondsOf = (store: Store, shot: Shot): number => shotFrames(store, shot) / (store.get("project", shot.projectId)?.data.fps ?? 24);

/** Exactly what will be priced and sent. A camera move he drew becomes the first and last picture of the clip. */
export async function recipeFor(store: Store, shot: Shot): Promise<Recipe> {
  const { model } = modelFor(store, shot);
  const framings = model.makes === "video" && model.accepts.start_image ? await framingsOf(store, shot) : undefined;
  return recipeWith(store, shot, { ...materialsOf(store, shot), ...framings });
}

/** The same without waiting for pictures, to notice when something in it changes. */
export const recipeKey = (store: Store, shot: Shot): string =>
  JSON.stringify([recipeWith(store, shot, materialsOf(store, shot)), coveredBeats(store, shot).map(({ data }) => data.move)]);

/** What the words of a clip are made from, as `recipeFor` sends them. The page shows and compares the same. */
export function clipSource(store: Store, shot: Shot, { params } = settingsNow(store, shot)): PromptSource {
  const roles = (params.roles ?? {}) as Record<string, string>;
  const isPictured = (id: string | undefined) => id !== undefined && roles[id] === "image_references" && Object.values(roles).includes("start_image");
  return { ...promptSource(store, shot), pictured: facesIn(store, shot).flatMap(({ person, where }) => (isPictured(pictureOf(store, person, shot.projectId)) ? [faceName(person, where)] : [])) };
}

/** Whether a price for this shot cuts the first and the last picture of a camera move out of its drawing. */
export function hasCutPictures(store: Store, shot: Shot): boolean {
  const { model } = modelFor(store, shot);
  return model.makes === "video" && model.accepts.start_image !== undefined && coveredBeats(store, shot).some(({ data }) => data.move);
}

/** A move ends on a picture that is cut from the drawing only when it is priced. Until then its name is enough. */
const materialsNow = (store: Store, shot: Shot): Materials => ({ ...materialsOf(store, shot), ...(hasCutPictures(store, shot) && { end: "end" }) });
const settingsNow = (store: Store, shot: Shot) => settingsFor(modelFor(store, shot).model, secondsOf(store, shot), "16:9", materialsNow(store, shot));

/**
 * Whether this is what a price for the shot would be asked for now. Pictures that are cut for a camera move are files
 * of their own with every cut, so of those it only compares what they are for.
 */
export function isRecipeOfNow(store: Store, shot: Shot, recipe: Recipe): boolean {
  const isCut = hasCutPictures(store, shot);
  const factsOf = ({ provider, model, prompt, params: { roles = {}, ...params }, referenceAssetIds }: Recipe) => {
    const useOf = (id: string): string => String((roles as Record<string, unknown>)[id] ?? "");
    return { provider, model, prompt, params, files: referenceAssetIds.map((id) => (isCut && /^(start|end)_image/.test(useOf(id)) ? useOf(id) : `${id} ${useOf(id)}`)).toSorted() };
  };
  return same(factsOf(recipe), factsOf(recipeWith(store, shot, materialsNow(store, shot))));
}

/** The files that a price for this shot would send, by name. A camera move makes two of the first picture. */
export function filesToSend(store: Store, shot: Shot): string[] {
  const { start } = materialsOf(store, shot);
  const ids = settingsNow(store, shot).referenceAssetIds;
  const nameOf = (id: string | undefined): string => store.get("asset", id)?.data.name ?? "a picture";
  return ids.map((id) => (!ids.includes("end") ? nameOf(id) : id === "end" ? `${nameOf(start)} as the camera ends` : id === start ? `${nameOf(id)} as the camera starts` : nameOf(id)));
}

function recipeWith(store: Store, shot: Shot, materials: Materials): Recipe {
  const { model } = modelFor(store, shot);
  const aspect = store.get("project", shot.projectId)?.data.aspect ?? "16:9";
  const settings = settingsFor(model, secondsOf(store, shot), aspect, materials);
  const { params, referenceAssetIds } = settings;
  const source = clipSource(store, shot, settings);
  return {
    provider: model.provider,
    model: model.id,
    prompt: composePrompt(source),
    params: { ...params, ...savedFor(model, shot.data.params) },
    referenceAssetIds,
    // Written down now, because the script can change after the take is made. What a prompt of his own asks for, only he knows.
    ...(model.makes === "video" && !shot.data.prompt && { lines: linesToSay(source) }),
  };
}
