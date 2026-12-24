import { cueOf, isOnScreen, plainName } from "../../../web/src/film/index.ts";
import type { WrittenScene } from "./script.ts";

type Beat = WrittenScene["beats"][number];
type Way = NonNullable<WrittenScene["ways"]>[number];

/** Words on one of these are part of the picture, and no card. */
const ON_A_THING = /\b(?:phone|laptop|tv|television|monitor|sign|door|wall|window|poster|note|letter|post|shirt|cap|mug)\b/i;
/** What is said of a card. It is no picture, so a card needs neither. */
const IS_CARD = /\b(?:words?|text|titles?|cards?|slide|logo|black)\b/i;

/** Where the closing words of a scene begin, or its end when it has none. `isHeard` says whose voice nobody is seen with. With `isCard` nothing in the scene is played. */
function closingAt(beats: readonly Pick<Beat, "speaker" | "line" | "action">[], isHeard: (speaker: string) => boolean, isCard = false): number {
  const isWords = (beat: (typeof beats)[number]): boolean => isOnScreen(beat) && beat.line.trim() !== "" && !ON_A_THING.test(beat.action);
  const isSound = ({ line, action }: (typeof beats)[number]): boolean => line.trim() === "" && cueOf(action) !== undefined;
  const isVoice = (beat: (typeof beats)[number]): boolean => !isOnScreen(beat) && beat.line.trim() !== "" && beat.speaker.trim() !== "" && isHeard(beat.speaker);
  let from = beats.length;
  while (from > 0) {
    const beat = beats[from - 1];
    if (!beat || !(isWords(beat) || isSound(beat) || isVoice(beat))) break;
    from -= 1;
  }
  const first = beats.findIndex((beat, index) => index >= from && isWords(beat));
  if (first < 0) return beats.length;
  if (isCard && from === 0) return 0;
  // A voice that leads into the words comes along. A sound before them is still from the scene, such as a message that is sent.
  let start = first;
  while (start > from) {
    const beat = beats[start - 1];
    if (!beat || !isVoice(beat) || beat.action.trim()) break;
    start -= 1;
  }
  const isPlayed = beats.slice(0, start).some((beat) => !isSound(beat));
  return isPlayed ? start : first;
}

/** Ways of a card say nothing of a picture. With one, taking it would make the card a scene that is drawn. */
const onCard = (ways: readonly Way[]): Way[] => ways.map(({ camera: _, ...way }) => (way.place === "after" ? way : { ...way, action: "" }));

/**
 * Gives the last words of a film a scene of their own. Left in the last scene that is played they are small captions
 * over it, and the brand's own ending, which takes the place of a card, never comes. Nothing is said differently.
 */
export function withClosing(scenes: readonly WrittenScene[]): WrittenScene[] {
  const last = scenes.at(-1);
  if (!last) return [];
  const seen = new Set(scenes.flatMap(({ who }) => who.map(plainName)));
  const isHeard = (speaker: string): boolean => !speaker.split(/\s+and\s+|[&/,+]/i).some((name) => seen.has(plainName(name)));
  const isCard = last.who.length === 0 && (!last.camera.trim() || IS_CARD.test(`${last.action} ${last.camera}`));
  const from = closingAt(last.beats, isHeard, isCard);
  if (from === last.beats.length) return [...scenes];
  // It is on its own already. A camera on a card would make it a picture.
  if (from === 0) return isCard ? [...scenes.slice(0, -1), { ...last, camera: "", place: "", ...(last.ways && { ways: onCard(last.ways) }) }] : [...scenes];
  const played: WrittenScene = { ...last, beats: last.beats.slice(0, from) };
  // The ways of the played scene end where it does, or the words would come twice.
  const ways = last.ways?.flatMap((way): Way[] => {
    if (way.place === "after") return [way];
    const lines = way.lines.slice(0, closingAt(way.lines.map(({ speaker = "", text, action = "" }) => ({ speaker, line: text, action })), isHeard));
    return lines.length > 0 ? [{ ...way, lines }] : [];
  });
  const card: WrittenScene = { title: "End card", action: "", sound: "", place: "", camera: "", who: [], beats: last.beats.slice(from) };
  if (ways && ways.length > 0) played.ways = ways;
  else if (last.ways) {
    // They were only about the words, so they go with them.
    delete played.ways;
    delete played.way;
    card.ways = onCard(last.ways);
    if (last.way) card.way = last.way;
  }
  return [...scenes.slice(0, -1), played, card];
}
