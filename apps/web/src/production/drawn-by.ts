import type { Recipe } from "../protocol";
import { isFreeDrawer } from "../protocol/providers";
import type { Reader } from "../store/reader";
import type { Take } from "./read";

/** Who draws: whoever the director chose, on their subscription, or a model that charges for each. For judging a storyboard, not for the film. */
export type Engine = "free" | "paid";
/** ALM puts in whom the director chose when the drawing is asked for, so a page with older settings can't send it to somebody else. */
export const FREE = { provider: "codex", model: "image_generation" };
/** The paid one follows directions, takes photos of the cast, and costs 0.75 credits with or without them. */
export const MODEL = "gpt_image_2_6";
export const SETTINGS = { quality: "low", resolution: "1k" };

export const engineOf = ({ provider }: Recipe): Engine => (isFreeDrawer(provider) ? "free" : "paid");

/** Whether this was asked for as a drawing for the storyboard. It is no take to choose from, however many there are. */
export const isForDrawing = ({ recipe }: Pick<Take["data"], "recipe">): boolean =>
  engineOf(recipe) === "free" || (recipe.model === MODEL && recipe.params.quality === SETTINGS.quality);

/** Whether a take is a drawing for the storyboard. */
export const isDrawing = (store: Reader, take: Take): boolean => isForDrawing(take.data) && store.get("asset", take.data.assetId)?.data.media === "image";
