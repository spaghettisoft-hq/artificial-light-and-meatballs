import type { Recipe } from "../protocol";
import type { Reader } from "../store/reader";
import type { Take } from "./read";

/** Who draws: ChatGPT's own tool on the director's subscription, or a model that charges for each. For judging a storyboard, not for the film. */
export type Engine = "free" | "paid";
export const FREE = { provider: "codex", model: "image_generation" };
/** The paid one follows directions, takes photos of the cast, and costs 0.75 credits with or without them. */
export const MODEL = "gpt_image_2_6";
export const SETTINGS = { quality: "low", resolution: "1k" };

export const engineOf = ({ provider }: Recipe): Engine => (provider === FREE.provider ? "free" : "paid");

/** Whether this was asked for as a drawing for the storyboard. It is no take to choose from, however many there are. */
export const isForDrawing = ({ recipe }: Pick<Take["data"], "recipe">): boolean =>
  engineOf(recipe) === "free" || (recipe.model === MODEL && recipe.params.quality === SETTINGS.quality);

/** Whether a take is a drawing for the storyboard. */
export const isDrawing = (store: Reader, take: Take): boolean => isForDrawing(take.data) && store.get("asset", take.data.assetId)?.data.media === "image";
