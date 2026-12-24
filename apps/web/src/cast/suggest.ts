import { shapeOf } from "../media";
import type { DataOf } from "../protocol";
import { FEELINGS, type Feeling, type Target } from "./sheet";

const FACES: Record<Feeling, RegExp> = {
  neutral: /neutral|calm/,
  happy: /happy|smil|laugh|joy|grin/,
  sad: /sad|cry/,
  angry: /angry|furious|shout/,
  surprised: /surpris|shock/,
  afraid: /afraid|scared|fear|worried/,
};

const VIEWS = [
  ["threeQuarter", /three.?quarter|3.?4/],
  ["side", /\bside\b|profile/],
  ["back", /\bback\b|behind/],
  ["hands", /\bhands?\b/],
  ["front", /\bfront\b/],
] as const;

/** Where a picture probably goes, from its name and its tags. A guess, so it is only ever offered. */
export function suggest(asset: DataOf<"asset">): Target | null {
  if (asset.media === "video") return { place: "clip" };
  if (asset.media !== "image" || asset.photoOfPerson) return null;
  const words = [asset.name, ...asset.tags].join(" ").toLowerCase().replace(/[-_.]/g, " ");
  const view = VIEWS.find(([, pattern]) => pattern.test(words));
  if (view) return { place: view[0] };
  const feeling = FEELINGS.find((each) => FACES[each].test(words));
  if (feeling) return { place: "face", feeling };
  return shapeOf(asset) < 0.7 ? { place: "pose" } : null;
}
