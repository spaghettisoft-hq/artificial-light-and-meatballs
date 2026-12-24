import type { Place } from "./person.ts";

/** One drawing for the sheet, and the places it fills. */
export type View = {
  /** The same each time, so a job that runs again knows what is done. */
  key: string;
  /** What he reads while it is drawn, after "Drawing". */
  saying: string;
  title: string;
  aspect: string;
  prompt: string;
  places: readonly (Pick<Place, "place"> & Partial<Pick<Place, "feeling" | "label">>)[];
};

const SAME = "Picture 1 is the approved picture of this person. Draw that very person again: the same face with the same nose, eyes, eyebrows, marks and hair, the same age, the same build and proportions, the same clothes down to every pocket, buckle and stain, with the same things on the same side of the body. The same light, the same plain background, and the same kind of picture, made in the same way from the same materials.";
const WHOLE = "The person stands exactly as in Picture 1, arms hanging, full length from the top of the head to the soles of the shoes, as large in the picture as there. Nobody else is in it.";
const turned = (words: string) => `${SAME}\n\nOnly the camera is different now: ${words} ${WHOLE}`;

/**
 * The views are drawn one by one, and all six faces on one page. In a trial, three views on one sheet lost what
 * hangs from a belt and gave a face a third of the size. Six faces on one page were more alike than six drawings.
 */
export const VIEWS: readonly View[] = [
  {
    key: "threeQuarter", saying: "the three-quarter view", title: "three-quarter", aspect: "2:3, upright", places: [{ place: "threeQuarter" }],
    prompt: turned("it has gone part of the way round, so the person is seen in three-quarter view, turned about 45 degrees to the left of the picture, the head turned with the body and the eyes looking the way the head points."),
  },
  {
    key: "side", saying: "the side", title: "side", aspect: "2:3, upright", places: [{ place: "side" }],
    prompt: turned("it looks at the person exactly from the side, a pure profile facing the left edge of the picture. One eye, one ear and one arm are seen. The nose stands out against the background. What hangs or is worn on the far side of the body is out of sight."),
  },
  {
    key: "faces", saying: "the faces", title: "face", aspect: "3:2, lying",
    places: (["neutral", "happy", "sad", "angry", "surprised", "afraid"] as const).map((feeling) => ({ place: "face" as const, feeling })),
    prompt: `${SAME}\n\nThis is a page of expressions for a character sheet: the head and shoulders of the same person six times, in two rows of three, each the same size, straight from the front, in the same light, in six equal squares that fill the whole picture and touch without lines. In this order: first row neutral, happy with a real laugh that has the eyes in it, sad. Second row angry, surprised, afraid. Each is shown the way this very person would, and clear enough to read from across a room. Only the expression changes. The face, the hair and the clothes stay the same.`,
  },
  {
    key: "back", saying: "the back", title: "back", aspect: "2:3, upright", places: [{ place: "back" }],
    prompt: turned("it stands behind the person. The back of the head, the back of the clothes and the heels are seen, and nothing of the face. What is on their right in Picture 1 is on their right here."),
  },
  {
    key: "hands", saying: "the hands", title: "hands", aspect: "3:2, lying", places: [{ place: "hands", label: "Hands" }],
    prompt: `${SAME}\n\nThis one is only of their hands, close up, side by side in front of the plain background: on the left the back of one hand, relaxed, and on the right the same person's hand holding something small that is theirs. The skin, the age, the nails, the sleeves and whatever they wear on the wrist or the fingers are those of Picture 1. No face is in it.`,
  },
];

/** How they stand when nobody tells them to. It needs the words, so it comes after them. */
export const poseView = (mannerisms: string): View => ({
  key: "pose", saying: "how they stand", title: "pose", aspect: "2:3, upright", places: [{ place: "pose", label: "In their own way" }],
  prompt: `${SAME}\n\nThe person is seen full length, from the front, on the same plain background, and stands the way they do when nobody tells them how: ${mannerisms}\n\nOnly the pose and the expression are different from Picture 1. Nobody else is in it.`,
});

const FRONT: View = {
  key: "front", saying: "the front", title: "front", aspect: "2:3, upright", places: [{ place: "front" }],
  prompt: `${SAME}\n\nThe camera is where it was: straight from the front, with a neutral face that looks into the lens. ${WHOLE}`,
};

/** One place again, because he wants it different. A face he talks about is drawn by itself, large. `wears` is there when it isn't what they wear in the front. */
export function oneView(one: Pick<Place, "place"> & Partial<Pick<Place, "feeling" | "label">>, mannerisms: string, wears = ""): View {
  const view = viewOf(one, mannerisms);
  return wears ? { ...view, prompt: `${view.prompt}\n\nThe clothes are the one thing that is not as in Picture 1. The person wears this instead: ${wears}` } : view;
}

function viewOf({ place, feeling, label }: Pick<Place, "place"> & Partial<Pick<Place, "feeling" | "label">>, mannerisms: string): View {
  if (place === "face") {
    const how = feeling ?? label ?? "as the director says";
    return { key: `face/${how}`, saying: `the ${how} face`, title: `face, ${how}`, aspect: "1:1, square", places: [{ place, ...(feeling && { feeling }) }], prompt: `${SAME}\n\nOnly the camera and the expression are different now: the head and shoulders, straight from the front, filling the picture. The expression: ${how}. The whole face shows it, the way this very person would, and stays the same face.` };
  }
  return [FRONT, ...VIEWS, poseView(mannerisms)].find((view) => view.places.some((one) => one.place === place)) ?? poseView(mannerisms);
}
