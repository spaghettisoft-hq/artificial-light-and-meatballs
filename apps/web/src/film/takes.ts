import type { AssetData, EntityOf } from "./types";

type Take = EntityOf<"take">;
type MediaOf = (take: Take) => AssetData["media"] | undefined;

/**
 * Whether it was made for an approved scene and nobody has picked it. Effects are put on in the background, and what the director approved
 * goes on as it was until they say so, also when that was a frame and no take. It stays that way when the scene is opened again.
 */
export function waitsForPick({ data: { status, recipe } }: Pick<Take, "data">): boolean {
  const { postfx } = recipe.params;
  return status !== "picked" && typeof postfx === "object" && postfx !== null && "waits" in postfx && postfx.waits === true;
}

/**
 * The take a shot has when nobody picked one: the newest that can be watched. A drawing that is on its way,
 * or that failed, names the one it is drawn over. Until there is something better, that one stays up. Of two
 * that the critic compared, it is the better one.
 */
export function newestOf(takes: readonly Take[]): Take | undefined {
  const byId = new Map(takes.map((take) => [take.id, take]));
  const isThere = ({ data }: Take): boolean => (data.status === "ready" || data.status === "picked") && data.assetId !== undefined;
  /** The critic liked another one better, and that one can be watched. */
  const isPassedOver = ({ data }: Take): boolean => {
    const better = byId.get(data.critic?.betterTakeId ?? "");
    return better !== undefined && isThere(better);
  };
  return takes
    .toSorted((a, b) => a.data.number - b.data.number)
    .reduce<Take | undefined>((newest, take) => {
      const { status, assetId, recipe } = take.data;
      if (status === "ready" && assetId) return isPassedOver(take) || waitsForPick(take) ? newest : take;
      const over = status === "waiting" || status === "failed" ? byId.get(String(recipe.params.over)) : undefined;
      return over?.data.assetId && over.data.status !== "rejected" ? over : newest;
    }, undefined);
}

/**
 * The take a shot shows. His pick wins. A drawing that only came back with an undo is no pick of his, and
 * footage that is newer takes its place.
 */
export function shownOf(picked: Take | undefined, newest: Take | undefined, mediaOf: MediaOf): Take | undefined {
  if (!picked || !newest) return picked ?? newest;
  const isStandIn = picked.data.status === "ready" && mediaOf(picked) === "image";
  return isStandIn && mediaOf(newest) === "video" && newest.data.number > picked.data.number ? newest : picked;
}
