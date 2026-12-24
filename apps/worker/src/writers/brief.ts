import { characterWords, promptText, setWords } from "../../../web/src/cast/prompt.ts";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { parseScript } from "../../../web/src/story/parse.ts";
import { type Kit, kitOf } from "../../../web/src/kit/kit-of.ts";
import { describeLimits } from "../../../web/src/kit/limits.ts";
import { page, part } from "../agents/prompts.ts";
import type { Snapshot } from "../snapshot.ts";

/** How fast people talk in `docs/protocol.md`. */
export const WORDS_PER_SECOND = 2.6;
/** From here on an idea is the film itself, and not the start of one. */
const WHOLE_WORDS = 120;
const WHOLE_LINES = 3;

/** A page says how somebody says it, and then "ten pee em" was in their line. */
const HOW_IT_IS_WRITTEN = "Some of them have a note on how they say a word, such as “ten pee em”. That is for their voice. In a line it is written as everybody writes it: “10 PM”.";

/** Everything a writer should know about the job, and nothing about who else is writing. */
export function briefFor(now: Snapshot): string {
  const { data } = now.project;
  return page(
    part("The idea, in the director's words", data.idea ?? data.title),
    part("The job", describeJob(now)),
    part("The brand", describeBrand(now)),
    part("What everything in the film looks like", lookOf(now)),
    part("The cast you may use", now.cast.map(describePerson)),
    part("How a word is written", now.cast.length + now.players.length > 0 ? [HOW_IT_IS_WRITTEN] : []),
    part("Who plays whom already", describeCasting(now)),
    part("The studio's own people, who can play a role in it", now.players.map(describePerson)),
    part("The places you may use", now.places.map(describePlace)),
    part("What the director wants to borrow", now.list("reference").map(({ data: { title, url, borrow } }) => `- ${title}${url ? ` (${url})` : ""}: ${borrow || "they didn't say what"}`)),
  );
}

/** What its product or the film itself says it looks like, or nothing. */
export const lookOf = (now: Snapshot): string => kitFor(now).look;

/** The length he set. Without one the idea decides, and nobody may guess. */
export function secondsOf(now: Snapshot): number | undefined {
  const { targetFrames, fps } = now.project.data;
  return targetFrames ? Math.round(targetFrames / fps) : undefined;
}

export const wordsIn = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;

/** What people say in his idea, where he wrote it as dialogue. */
const spokenIn = (idea: string): string[] => parseScript(idea).flatMap(({ beats }) => beats.flatMap(({ speaker, line }) => (speaker && line ? line : [])));

/** Whether he told the film from start to end. Then nobody needs an angle, and there is no other film to look for. */
export function isWholeFilm(now: Snapshot): boolean {
  const { idea = "" } = now.project.data;
  return wordsIn(idea) >= WHOLE_WORDS || spokenIn(idea).length >= WHOLE_LINES;
}

function describeJob(now: Snapshot): string {
  const { type, aspect } = now.project.data;
  const kind = type === "commercial" ? "A filmed commercial" : type === "presentation" ? "A talk with moments on screen" : `A ${type}`;
  return `${kind}, ${aspect}. ${describeLength(now)}`;
}

function describeLength(now: Snapshot): string {
  const seconds = secondsOf(now);
  if (seconds) return `About ${seconds} seconds. Everything spoken together is at most ${Math.round(seconds * WORDS_PER_SECOND * 0.8)} words, because pauses and pictures need room.`;
  const words = wordsIn(spokenIn(now.project.data.idea ?? "").join(" "));
  const his = words > 0 ? ` The dialogue they wrote themselves is ${words} words, which is about ${Math.max(1, Math.round(words / WORDS_PER_SECOND))} seconds of talking.` : "";
  return `They set no length, so their idea decides: the film is as long as it takes to tell all of it.${his}`;
}

/** What this film is made with: its workspace's kit, with what its campaign does differently. */
export const kitFor = (now: Snapshot): Kit => kitOf(now, now.project.data);

export function describeBrand(now: Snapshot): string {
  const kit = kitFor(now);
  if (!kit.brand) return "";
  const sounds = kit.sonicAssetIds.flatMap((id) => now.get("asset", id)?.data.name.replace(/\.\w+$/, "") ?? []);
  // Until a kit has taglines, they are among its end cards.
  const endCards = kit.taglines.length > 0 ? [] : kit.brand.data.endCards.flatMap((card) => ("text" in card ? card.text : []));
  return [
    kit.name,
    kit.campaign && `This is for its campaign “${kit.campaign.data.name}”.${kit.brief ? ` ${kit.brief}` : ""}`,
    ...describeLimits(kit),
    kit.product && `What it is, how it is used and what it looks like. It is never anything else, whatever its name sounds like:\n${kit.product}`,
    kit.humor && `What is funny here and what never is. The lines in it show the tone. Write your own:\n${kit.humor}`,
    kit.serious && `When to be serious: ${kit.serious}`,
    kit.voice && `How it sounds: ${kit.voice}`,
    kit.claims.length > 0 && `What it may claim, and nothing beyond this:\n${kit.claims.map((claim) => `- ${claim}`).join("\n")}`,
    kit.bannedWords.length > 0 && `Never say: ${kit.bannedWords.join(", ")}`,
    kit.taglines.length > 0 && `Its taglines, word for word:\n${kit.taglines.map((line) => `- ${line}`).join("\n")}`,
    sounds.length > 0 && `Its sounds, by name: ${sounds.join(" / ")}`,
    endCards.length > 0 && `End cards: ${endCards.join(" / ")}`,
  ].filter(Boolean).join("\n");
}

/** Who plays what already. He can change it with one press, and the next script keeps his choice. */
const describeCasting = (now: Snapshot): string[] => {
  const names = new Map(now.cast.map(({ id, data }) => [id, data.name]));
  // Whoever was found for this film is in it under their own name.
  return (now.project.data.casting ?? []).filter(({ role, characterId }) => role !== names.get(characterId)).flatMap(({ role, characterId }) => (names.get(characterId) ? [`- The ${role.replace(/^(?:the|an?) /i, "")} is ${names.get(characterId)}.`] : []));
};

/** The very words his character page promises to send. */
export const describePerson = ({ data }: EntityOf<"character">): string => `- ${promptText(characterWords(data))}`;

export const describePlace = ({ data }: EntityOf<"set">): string => `- ${promptText(setWords(data))}`;

export function describePitch({ data }: EntityOf<"pitch">): string {
  const lines = data.lines.map(({ speaker, text, action }) => `- ${speaker ? `${speaker}: ` : ""}${text}${action ? ` (${action})` : ""}`);
  return [`“${data.title}”`, data.premise, "", ...lines, "", `What this writer says about it: ${data.why}`].join("\n");
}

/** What he kept and what he passed on, so another round moves on from there. */
export function earlierRounds(now: Snapshot, round: number): string {
  const earlier = now.list("pitch").filter(({ data }) => data.round < round && data.premise !== "" && !data.madeFrom).sort((a, b) => a.data.round - b.data.round);
  if (earlier.length === 0) return "";
  const kept = earlier.flatMap(({ data }) => data.lines.filter((line) => line.kept).map((line) => `- ${line.speaker ? `${line.speaker}: ` : ""}“${line.text}” (from “${data.title}”)`));
  const passed = earlier.filter(({ data }) => !data.lines.some((line) => line.kept)).map(({ data }) => `- “${data.title}”: ${data.premise}`);
  return page(
    part("Lines they kept from earlier rounds", kept.length > 0 ? ["They laughed at these. Work out what they have in common and go further that way. You may use one, word for word.", ...kept] : ""),
    part("Pitches they passed on", passed.length > 0 ? [isWholeFilm(now) ? "These were takes on their film. It is still their film, so keep their story, and make other choices than these did." : "Don't come back with these, or with the same joke in another coat.", ...passed] : ""),
  );
}

/** The script as a reader sees it. */
export function scriptText(now: Snapshot): string {
  return now.scenes
    .map((scene, index) => {
      const beats = now.beatsOf(scene.id).map(({ data }) => `${data.speaker ? `${data.speaker}: ` : ""}${data.line}${data.action ? ` (${data.action})` : ""}`);
      return [`${index + 1}. ${scene.data.title}`, scene.data.action, ...beats].filter(Boolean).join("\n");
    })
    .join("\n\n");
}
