import { characterWords, type PromptPart, promptText, setWords } from "../cast/prompt";
import type { Box, DataOf, EntityOf } from "../protocol";
import type { Stretch } from "./follow";
import type { OnScreen } from "./screens";

/** What the files are that a prompt calls by number, such as `@video1`, for a model that gets a clip to follow. */
export type Guide = {
  /** The shot in rough 3D. `part` is where this shot is in it, when the clip has more than that. */
  staging?: { tag: string; part?: Stretch | undefined } | undefined;
  /** The still that shows each line, by its id, and when the line is. Only a clip of this very shot says that something comes at a certain moment. */
  beats: ReadonlyMap<string, { still?: string | undefined; time?: Stretch | undefined }>;
  /** Whose picture is which. Without it they are told apart by `pictured`. */
  people: readonly { tag: string; name: string }[];
  place?: string | undefined;
  /** The director's own clips, such as how somebody walks. */
  clips: readonly string[];
};

export type PromptSource = {
  shot: EntityOf<"shot">;
  beats: readonly EntityOf<"beat">[];
  /** Beats whose speaker he took out of the picture. */
  heardOnly: ReadonlySet<string>;
  scene: EntityOf<"scene"> | undefined;
  /** Whether the shot has every line of its scene, and so shows the scene as it is described. */
  isWholeScene: boolean;
  people: readonly EntityOf<"character">[];
  /** Whose face plays on a screen in the picture. They are not among the people. */
  onScreen?: readonly OnScreen[];
  place: EntityOf<"set"> | undefined;
  /** Where in it those sit or stand who are here. */
  seats: string;
  /** What is said about it, without whoever isn't here. */
  about?: Pick<DataOf<"set">, "description" | "notes"> | undefined;
  /** What everything in the film looks like: its product's look, or its own. */
  look: { text: string; href?: string } | undefined;
  /** What the film is for, when somebody uses it here. Its name alone may mean something else, such as a radio. */
  product: { name: string; text: string; href: string; pictureId?: string } | undefined;
  /** Whose picture goes along with a first frame, in their order. */
  pictured?: readonly string[];
  /** What goes along by number, once a clip to follow does. */
  guide?: Guide | undefined;
  /** Why he turned earlier takes down. */
  refused: readonly string[];
  /** Video-only guardrails (blocking unwanted provider music or burned-in text) on clips. */
  videoGuardrail?: string | undefined;
};

/** Video models such as Kling begin dropping details from the end of a prompt past roughly this length. */
export const LONG_PROMPT_CHARS = 1_800;

export type PromptLengthWarning = { chars: number; limit: number };

export function promptLengthWarning(prompt: string): PromptLengthWarning | undefined {
  return prompt.length > LONG_PROMPT_CHARS ? { chars: prompt.length, limit: LONG_PROMPT_CHARS } : undefined;
}

const ASKS_MUSIC = /\b(?:music|musical|score|song|songs|sing|sings|singing|sang|hum|hums|humming|melody|orchestra|band|choir|guitar|piano|violin|drums|soundtrack)\b/i;
const ASKS_TEXT = /\b(?:subtitle|subtitles|caption|captions|title card|text|words|letter|letters|sign|signs|logo|logos|banner|poster|headline|newspaper|label|labels|watermark)\b/i;
const GENERATED_GUARDRAIL = /^(?:(?:Sound effects only — no music, no score, no voices\.|No background music or score\.)(?: No subtitles or on-screen text\.)?|No subtitles or on-screen text\.)$/;

/** Keeps video models from inventing background music or burned-in text unless the director asked for them. */
export function videoGuardrailFor(source: PromptSource, generatesAudio = true): string {
  const own = ownWords(source);
  const visualWords = [own, source.shot.data.camera, source.look?.text ?? ""].join(" ");
  const hasContent = Boolean(
    visualWords.trim() || source.people.length > 0 || (source.onScreen?.length ?? 0) > 0 || source.place || source.product || source.guide || source.refused.length > 0,
  );
  if (!hasContent) return "";
  const audioWords = [visualWords, source.scene?.data.sound ?? ""].join(" ");
  // Only suppress voices when ALM wrote the shot from dialogue-free beats; custom prompts may include dialogue in any phrasing.
  const isSilentBoardShot = !source.shot.data.prompt.trim() && linesToSay(source).length === 0;
  const parts: string[] = [];
  if (generatesAudio && !ASKS_MUSIC.test(audioWords)) {
    parts.push(isSilentBoardShot ? "Sound effects only — no music, no score, no voices." : "No background music or score.");
  }
  if (!ASKS_TEXT.test(visualWords)) {
    parts.push("No subtitles or on-screen text.");
  }
  return parts.join(" ");
}

/** Words that came from one thing, such as a character. */
export type PromptGroup = { id: string; label: string; href?: string; text: string };

const UNSEEN = /^(on screen|narrator|narration|announcer|voice ?-?over|v\.?o\.?)$/i;

/** Whether a line is said by somebody in the picture. A narrator isn't, and neither is a sign. */
export function isSaidOnCamera({ data: { line, speaker } }: { data: Pick<DataOf<"beat">, "line" | "speaker"> }): boolean {
  const name = speaker?.trim() ?? "";
  return line.trim() !== "" && name !== "" && !UNSEEN.test(name);
}

/** Whether the beat's person is in the picture: they say its line, or only do something. */
export function isInPicture(beat: { data: Pick<DataOf<"beat">, "action" | "line" | "speaker" | "characterId"> }): boolean {
  const { action, line, speaker, characterId } = beat.data;
  if (line.trim()) return isSaidOnCamera(beat);
  const name = speaker?.trim() ?? "";
  return action.trim() !== "" && (name !== "" || characterId !== undefined) && !UNSEEN.test(name);
}

/** The screen somebody speaks from. */
const screenOf = ({ data }: EntityOf<"beat">, onScreen: readonly OnScreen[]): string | undefined =>
  onScreen.find(({ person }) => person.id === data.characterId || person.data.name.trim().toLowerCase() === data.speaker?.trim().toLowerCase())?.where;

type Board = Pick<PromptSource, "beats" | "heardOnly" | "scene" | "isWholeScene" | "onScreen">;

/** What happens in one line, and who says what. */
function wordsOf(beat: EntityOf<"beat">, { heardOnly, onScreen = [] }: Board): string {
  const { action, speaker, line } = beat.data;
  const screen = screenOf(beat, onScreen);
  const where = screen ? `, on ${screen},` : heardOnly.has(beat.id) ? ", off camera," : "";
  return [sentence(action), isSaidOnCamera(beat) ? `${speaker?.trim()}${where} says: “${line.trim()}”` : ""].filter(Boolean).join(" ");
}

/** For a part of the scene, what happens in it says more than how the scene opens. */
const opening = ({ isWholeScene, beats, scene }: Board): string => (!isWholeScene && beats.some(({ data }) => data.action.trim()) ? "" : sentence(scene?.data.action ?? ""));

/** What happens in the shot, from the board, for when he hasn't written it himself. */
export const wordsFromBoard = (board: Board): string => [opening(board), ...board.beats.map((beat) => wordsOf(beat, board))].filter(Boolean).join(" ");

/** "2.0 to 3.5 s" */
const timed = ({ from, to }: Stretch): string => `${from.toFixed(1)} to ${to.toFixed(1)} s`;

/** The same with when each line is and which still shows it, for a model that follows a clip. */
function timedWords(source: PromptSource, { beats }: Guide): string {
  const lines = source.beats.map((beat) => {
    const { still, time } = beats.get(beat.id) ?? {};
    const words = wordsOf(beat, source);
    const about = [time && timed(time), still && `as in ${still}`].filter(Boolean).join(", ");
    return about && (words || still) ? `[${about}]${words && ` ${words}`}` : words;
  });
  return [opening(source), ...lines].filter(Boolean).join("\n");
}

/** What each file that goes along is there for. Without it a model takes the plain bodies of the staging for how it should look. */
function guideWords({ staging, beats, people, place, clips }: Guide, isTimed: boolean): string {
  const names = [...new Set([...beats.values()].flatMap(({ still }) => still ?? []))];
  const moments = [...beats.values()].flatMap(({ still, time }) => (still && time ? [`At ${time.from.toFixed(1)} s it looks as in ${still}`] : []));
  return [
    staging && `Follow ${staging.tag} ${staging.part ? `from ${timed(staging.part)}, which is all of this shot` : "from start to end"}: its camera, its timing, and where everybody and everything is. It is a rough 3D model of this very shot, so take nothing else from it: not the plain bodies, the flat colors or the bare surfaces.`,
    // His own words don't say when what is.
    !isTimed && moments.length > 1 && `${moments.join(". ")}.`,
    names.length > 0 && `${listed(names)} ${names.length === 1 ? "is a frame" : "are frames"} of the finished film. The people, their clothes, the place and the light look like that all the way through.`,
    ...people.map(({ tag, name }) => `${tag} is ${name} from the front. Take the face and how it moves from it, and nothing else.`),
    place && `${place} is the place.`,
    clips.length > 0 && `${listed(clips)} ${clips.length === 1 ? "shows" : "show"} how to move. Take only the movement from there, and not who is in it or where.`,
  ].filter(Boolean).join(" ");
}

const listed = (tags: readonly string[]): string => new Intl.ListFormat("en", { type: "conjunction" }).format(tags).replace(/^t/, "T");

/** What somebody in the picture is asked to say. */
export const linesToSay = ({ beats }: Pick<PromptSource, "beats">): { beatId: string; text: string }[] => beats.filter(isSaidOnCamera).map(({ id, data }) => ({ beatId: id, text: data.line.trim() }));

/** His own words if there are any. */
export const ownWords = (source: PromptSource): string => source.shot.data.prompt || wordsFromBoard(source);

/** What everything looks like. It comes before all other words, because it is true for all of them. */
export const lookWords = ({ look }: Pick<PromptSource, "look">): PromptGroup[] =>
  look?.text.trim() ? [{ id: "look", label: "The look", text: sentence(look.text), ...(look.href && { href: look.href }) }] : [];

/** What ALM adds to his words, and where each part came from. */
export function addedWords({ shot, beats, people, onScreen = [], place, seats, about, product, pictured = [], guide, refused, videoGuardrail }: PromptSource): PromptGroup[] {
  const directed = beats.flatMap(({ data }) => [data.move ? moveWords(data.move) : "", sentence(data.gesture ?? "")]);
  const group = (id: string, label: string, text: string, href?: string): PromptGroup[] => (text ? [{ id, label, text, ...(href && { href }) }] : []);
  const avoided = refused.map((one) => sentence(one.replace(/\s*\n+\s*/g, " "))).filter(Boolean).join(" ");
  return [
    ...group("refused", "Last time", avoided ? `Avoid this: ${avoided}` : ""),
    ...group("guardrail", "Keep out", videoGuardrail ? sentence(videoGuardrail) : ""),
    ...group("directed", "Directed", directed.filter(Boolean).join(" ")),
    ...people.flatMap(({ id, data }) => group(id, data.name || "Someone", partsText(characterWords(data)), `/cast/${id}`)),
    ...onScreen.flatMap(({ person: { id, data }, where }) => group(id, data.name || "Someone", `${data.name || "Someone"} is only a face on ${where} and is not in the room. The face there is this one: ${partsText(characterWords(data))}`, `/cast/${id}`)),
    ...(product ? group("product", product.name, product.text ? `${product.name} is this and nothing else, whatever its name sounds like. ${sentence(product.text)}` : "", product.href) : []),
    ...(place ? group(place.id, place.data.name || "The set", partsText(setWords({ ...place.data, ...about, seating: seats })), `/sets/${place.id}`) : []),
    ...group("pictures", "The other pictures", pictureWords(pictured)),
    ...group("guide", "The files", guide ? guideWords(guide, !shot.data.prompt) : ""),
  ];
}

/** What the pictures of the people are there for. Without it a clip takes the clothes or the pose from them too. */
function pictureWords(names: readonly string[]): string {
  const [name] = names;
  if (!name) return "";
  const which = names.length === 1 ? `The other picture is ${name} from the front. Take the face and how it moves from it` : `The other pictures are ${names.slice(0, -1).join(", ")} and ${names.at(-1)}, in that order, each from the front. Take the face of each and how it moves from theirs`;
  const apart = names.length > 1 ? " Nobody has the face, hair or clothes of the other." : "";
  return `${which}, and nothing else: not the clothes, the background or the poses. The first frame decides the clothes, the place and the light.${apart}`;
}

/** All that a model is told, before anything in it is put another way for its provider. */
export function composePrompt(source: PromptSource): string {
  const own = source.guide && !source.shot.data.prompt ? timedWords(source, source.guide) : ownWords(source);
  return [...lookWords(source).map(({ text }) => text), sentence(own), sentence(source.shot.data.camera), ...addedWords(source).map(({ text }) => text)].filter(Boolean).join("\n\n");
}

const STILL = "One still frame from a film, as the camera sees it. No words, captions or borders in the picture.";
/**
 * A kit says how each kind of shot is made, and every drawing hears all of it. With "split screens with a bold
 * diagonal" in there, somebody alone in a shop was drawn twice, on both sides of one.
 */
const ONE = "This is one picture of one moment, seen by one camera, and nobody is in it twice. What the look says of special kinds of shots, such as split screens, other screens and end cards, is for shots that are made that way. It counts here only when the scene or the camera described below asks for one.";
/** Asked for somebody who shakes their head, it draws a face nobody can make out. */
const SHARP = "A movement is shown in one moment of it, and everybody's face and hands are sharp, without motion blur.";

const thatCome = (first: number, count: number): string => (count === 1 ? `Picture ${first} that comes with this is` : `Pictures ${first} to ${first + count - 1} that come with this are`) + " from this studio's finished films.";

/**
 * What the pictures of the look are there for. In a blind test one whole still of somebody invented was best, and
 * without the last sentence whoever is in it turns up in the picture.
 */
export const lookPictureWords = (first: number, count: number): string =>
  `${thatCome(first, count)} Everybody in this frame comes from the same workshop, also somebody the words above describe like a real person. Take only from there how everybody in this film is made: the material, the way eyes, lids and noses are shaped, the size of the head and the mitten-like fingers. Whoever is in it is another person who isn't in this frame, so take nobody's face, color, hair, clothes, place or light from there, and none of its letters, logos or signs.`;

/** What a place is drawn from before anybody is in it. Whoever sits there would turn up in every scene. */
export function emptySetPrompt(look: string, place: Pick<EntityOf<"set">["data"], "name" | "description" | "notes">, seats: string, closeUps = 0): string {
  const { name, description, notes } = place;
  return [
    sentence(look), STILL, "The place itself, before anybody is here. Nobody is in the picture, not even in the background or on a screen, and every seat is free.",
    partsText(setWords({ name, description, notes })), seats && `These spots are there and all of them are free, seen from the front: ${sentence(seats)} There is no other seat.`, "Wide shot of the whole place from the front, at eye level, with everything in it to be seen.",
    closeUps > 0 && `${thatCome(1, closeUps)} This place comes from the same workshop. Take only from there what things are made of and how. Nobody and nothing from there is in this picture, and neither is its place or its light.`,
  ].filter(Boolean).join("\n\n");
}

/**
 * What a drawing for the storyboard is told: what we see and who is in it, and nothing that is said or
 * that moves. `photos` says who or what is on each picture that goes along, in their order. What he said
 * about earlier ones comes last, where `withoutRefusals` looks for it. In a set in 3D other pictures come before those of the
 * people, so `isInSet` leaves the numbers to whoever puts them together.
 */
export function stillPrompt(source: PromptSource, photos: readonly string[], isInSet = false): string {
  const { beats, heardOnly, look, onScreen = [] } = source;
  const isSeen = (beat: EntityOf<"beat">) => isInPicture(beat) && !heardOnly.has(beat.id);
  const names = [...new Set([...source.people.map(({ data }) => data.name.trim()), ...beats.filter(isSeen).map(({ data }) => data.speaker?.trim() ?? "")])].filter((name, index, all) => name && all.findIndex((one) => one.toLowerCase() === name.toLowerCase()) === index);
  const who = [names.length > 0 ? `In the picture: ${names.join(", ")}.` : "", ...onScreen.map(({ person, where }) => `On ${where}, not in the room: ${person.data.name}.`)].filter(Boolean).join(" ");
  const added = addedWords(source).filter(({ id }) => id !== "directed");
  const textOf = (groups: readonly PromptGroup[]) => groups.map(({ text }) => text);
  const pictures = photos.length > 0 ? `${isInSet ? `Among the pictures that come with this are ${photos.join(", ")}, each named with its number below` : `The pictures that come with this show, in order: ${photos.join(", ")}`}. Keep their looks${look ? ", and take nothing else from those pictures: not the place, the pose or the things around them" : ", and draw everything in the style of those pictures, the place as much as the people, so that every scene is from one film"}.` : "";
  // A model asked for "a smug billionaire" draws one everybody knows.
  const real = [...source.people, ...onScreen.map(({ person }) => person)].filter(({ data }) => data.likeness !== "fictional").map(({ data }) => data.name);
  const invented = `${real.length > 0 ? `Apart from ${real.join(" and ")}, everybody` : "Everybody"} in the picture is invented and resembles no real person.`;
  return [
    ...textOf(lookWords(source)), [STILL, SHARP, look && ONE].filter(Boolean).join(" "), invented, whatWeSee(source), who, ...cameraWords(source),
    ...textOf(added.filter(({ id }) => id !== "refused")), pictures, ...textOf(added.filter(({ id }) => id === "refused")),
  ].filter(Boolean).join("\n\n");
}

/** The part of a video prompt that comes before `addedWords` (look, action, camera). */
export function promptHead(source: PromptSource): string {
  const own = source.guide && !source.shot.data.prompt ? timedWords(source, source.guide) : ownWords(source);
  return [...lookWords(source).map(({ text }) => text), sentence(own), sentence(source.shot.data.camera)].filter(Boolean).join("\n\n");
}

/** The same prompt without what he said about earlier takes, whether placed right after the head or at the end. */
export function withoutRefusals(prompt: string, head?: string, allowTailStrip = true): string {
  if (head !== undefined) {
    if (!allowTailStrip) return prompt;
    if (head === "") return prompt.replace(/^Avoid this: [^\n]*(?:\n\n|$)/, "");
    if (!prompt.startsWith(`${head}\n\n`)) return prompt;
    const tail = prompt.slice(head.length + 2);
    const stripped = tail.startsWith("Avoid this: ")
      ? tail.replace(/^Avoid this: [^\n]*(?:\n\n|$)/, "")
      : tail.replace(/(?:^|\n\n)Avoid this: [^\n]*$/, "");
    return stripped ? `${head}\n\n${stripped}` : head;
  }
  return prompt.replace(/(?:^|\n\n)Avoid this: [^\n]*(?=\n\n|$)/g, "").replace(/^\n\n/, "");
}

/** Strips ALM's auto-added video guardrail paragraph strictly after `head` so director prose is never stripped. */
export function withoutVideoGuardrail(prompt: string, head?: string): string {
  if (head !== undefined) {
    if (head === "") {
      const parts = prompt.split("\n\n");
      return parts[0] !== undefined && GENERATED_GUARDRAIL.test(parts[0]) ? parts.slice(1).join("\n\n") : prompt;
    }
    if (!prompt.startsWith(`${head}\n\n`)) return prompt;
    const tail = prompt.slice(head.length + 2).split("\n\n");
    if (tail[0] !== undefined && GENERATED_GUARDRAIL.test(tail[0])) tail.shift();
    return tail.length > 0 ? `${head}\n\n${tail.join("\n\n")}` : head;
  }
  return prompt.split("\n\n").filter((part) => !GENERATED_GUARDRAIL.test(part)).join("\n\n");
}

/** How we see it. */
export const cameraWords = ({ shot }: Pick<PromptSource, "shot">): string[] => [sentence(shot.data.camera)].filter(Boolean);

/** What happens in a scene that is one picture: his own words for it, or else what the script says. */
export function whatWeSee({ shot, beats, scene, heardOnly, isWholeScene, onScreen = [] }: PromptSource): string {
  // "He looks up" says nothing about who, once a scene is one picture.
  const deeds = beats.map((beat) => (beat.data.action.trim() && screenOf(beat, onScreen) ? `${beat.data.speaker?.trim() || "The face"}, on ${screenOf(beat, onScreen)}: ${beat.data.action.trim()}` : beat.data.action.trim() && isInPicture(beat) && !heardOnly.has(beat.id) && beat.data.speaker?.trim() ? `${beat.data.speaker.trim()}: ${beat.data.action.trim()}` : beat.data.action));
  // For a part of the scene, what happens in it says more than how the scene opens.
  const opens = isWholeScene || !deeds.some((deed) => deed.trim()) ? (scene?.data.action ?? "") : "";
  return sentence(shot.data.prompt) || [scene?.data.title ?? "", opens, ...deeds].map(sentence).filter(Boolean).join(" ");
}

const partsText = (parts: readonly PromptPart[]): string => promptText(parts);

/** "Slow push in, drifting left." */
export function moveWords({ from, to }: { from: Box; to: Box }): string {
  const zoom = from.w / to.w;
  const size = zoom > 1.04 ? "Slow push in" : zoom < 0.96 ? "Slow pull out" : "";
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  const [side, up] = [Math.abs(dx) > 0.03 && (dx > 0 ? "right" : "left"), Math.abs(dy) > 0.03 && (dy > 0 ? "down" : "up")];
  const way = [side, up].filter(Boolean).join(" and ");
  if (!size && !way) return "The camera holds still.";
  return `${size || "Slow pan"}${way ? `${size ? ", drifting" : ""} ${way}` : ""}.`;
}

function sentence(text: string): string {
  const clean = text.trim();
  return !clean || /[.!?…]["”’)]?$/.test(clean) ? clean : `${clean}.`;
}
