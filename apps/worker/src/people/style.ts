import { knownWords } from "../../../web/src/kit/known.ts";
import { lookPictureWords } from "../../../web/src/production/prompt.ts";
import type { Along } from "./draw-person.ts";
import type { Style } from "./person.ts";

/** What a picture of the look is there for. `who` is the one being drawn. */
export const showsHow = ({ isPerson }: Style, who: string) => (assetId: string): Along => ({
  assetId,
  words: (picture) => (isPerson ? knownWords(picture, who)
    // Without this everybody got the nose of whoever is in that picture.
    : `${lookPictureWords(picture, 1)} How large a head or an eye is comes from there, also where the words about the look say something else. The nose, the face and the build of ${who} come from the words about them.`),
});
