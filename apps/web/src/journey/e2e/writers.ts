import type { Pictures, WrittenScene } from "../../../../worker/src/writers/script";
import type { Scene } from "../../../../worker/test/fake-agents";

/** The idea he types, and nothing else. */
export const IDEA = "A man hides his spare key so well that nobody can find it. Including him.";

const said = (speaker: string, text: string, action = "") => ({ row: "", speaker, text, action });
/** A film this short is one part. */
const part = (...lines: ReturnType<typeof said>[]) => [{ rows: ["R1"], name: "The key", what: "Nobody finds it.", approach: "", lines }];

const PITCHES = {
  claude: {
    title: "Nothing to Hide",
    premise: "He hid the spare key where no burglar would look. He is no burglar.",
    parts: part(said("Karen", "Where’s the spare key?"), said("Dave", "Somewhere no burglar would look."), said("Karen", "Where?"), said("Dave", "I’d have to look.")),
    why: "He is proud of the wrong thing.",
  },
  codex: {
    title: "The Professional",
    premise: "A burglar has been searching the garden since nine. He would like some help.",
    parts: part(said("Burglar", "I’ve been here since nine."), said("Dave", "Did you try the gnome?"), said("Burglar", "I tried the gnome."), said("Dave", "There are two gnomes.")),
    why: "They want the same thing and are both bad at it.",
  },
  agy: {
    title: "Archaeology",
    premise: "Three hundred years later, a team finds the key. It is for a door that is gone.",
    parts: part(said("Archaeologist", "It was sacred to them."), said("Student", "It says SPARE."), said("Archaeologist", "Sacred.")),
    why: "Everybody is certain and nobody is right.",
  },
} as const;

/** The two lines he keeps, from two different writers. */
export const KEPT = ["Somewhere no burglar would look.", "I tried the gnome."] as const;

const beat = (speaker: string, line: string, more: { kept?: string; action?: string; seconds?: number } = {}) => ({ kept: "", action: "", pause: 0, seconds: 0, ...more, speaker, line });

/** What the worker asks a script for. A new thing it asks for has to be answered here too, or this doesn't compile. */
type Beat = Omit<WrittenScene["beats"][number], "kept"> & { kept: string };
type Script = Pictures & { scenes: (Omit<WrittenScene, "beats"> & { beats: Beat[] })[] };

/** Claude's pitch with his two lines in it. The studio numbers what he kept, in an order this can't know. */
function script(step: string, garden: string): Script {
  // Without a kept line the script says it by itself.
  const line = (speaker: string, kept: string, words: string) => beat(speaker, kept ? "" : words, { kept });
  return {
    filmLook: "Filmed on a rainy evening, with one porch light.",
    looks: [
      { name: "Dave", look: "A man of fifty with a gray beard.", clothes: "A wet raincoat.", isReal: false },
      { name: "Karen", look: "A woman of fifty with short dark hair.", clothes: "A green coat.", isReal: false },
      { name: "Burglar", look: "A thin man of thirty.", clothes: "A striped jumper.", isReal: false },
    ],
    places: [
      { name: "Front step", look: "A blue door under a porch light, with a doormat and one flower pot.", seating: "Karen on the left, Dave by the door." },
      { name: "The garden", look: "A muddy flower bed along a fence, with two gnomes.", seating: "" },
    ],
    scenes: [
      {
        place: "Front step", camera: "Wide, from the street.", who: ["Karen", "Dave"],
        title: "Front step", action: "Rain. Karen holds two bags of shopping. Dave holds nothing.", sound: "Rain on a gutter",
        beats: [beat("Karen", "Where’s the spare key?"), line("Dave", step, KEPT[0])],
      },
      {
        place: "The garden", camera: "Close, at the height of the flowers.", who: ["Burglar", "Dave"],
        title: "The garden", action: "A burglar kneels by a flower bed with a torch in his mouth.", sound: "A trowel",
        beats: [beat("Dave", "Did you try the gnome?"), line("Burglar", garden, KEPT[1]), beat("Dave", "There are two gnomes.")],
      },
      { place: "", camera: "", who: [], title: "End card", action: "", sound: "A lock, closing", beats: [beat("On screen", "Nothing to hide.", { seconds: 3 })] },
    ],
  };
}

/** What the editor makes of the three drafts, and its scenes. Its words are other ones than in a script from a pick, so a test knows which one it sees. */
const together = () => {
  const { scenes, ...pictures } = script("", "");
  const words = ({ speaker, line }: Beat) => (speaker === "On screen" ? line : `${speaker} says it ${line.length} times.`);
  const parts = scenes.map(({ title: name, beats }, index) => ({
    name, rows: index === 0 ? ["R1", "R2"] : [], what: `${name}.`, isOpen: false,
    lines: beats.map((one) => ({ take: "", does: "", speaker: one.speaker, text: words(one), action: one.action })),
  }));
  let last = 0;
  const cut = scenes.map(({ beats, ...scene }) => ({ ...scene, lines: beats.map(({ pause, seconds }) => ({ line: `L${(last += 1)}`, action: "", pause, seconds })) }));
  return {
    script: { title: "Nothing to Hide", premise: "He hid it too well.", outline: parts.map(({ name }) => name), cast: [], parts, others: [], people: [], left: [], made: "Your idea, with the gnomes." },
    cut: { ...pictures, scenes: cut },
  };
};

const MORE_LINES = {
  alternates: [
    { text: "Nobody asked about the gnome.", why: "He is hurt." },
    { text: "Which gnome?", why: "It opens the door to the next line." },
    { text: "I’m not proud of what I did to the gnome.", why: "We don’t need to see it." },
  ],
};

const STORY = "A man locks himself out. A burglar tries to help. Neither can find the key.";

/** One gray dot, for every drawing. */
const GRAY = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** What every agent does on this film, most particular first. Whoever has no scene of his own pitches. */
export const SCENES: readonly Scene[] = [
  { tool: "codex", when: "One still frame from a film", say: "Done.", draw: GRAY, left: { rateLimits: { primary: { usedPercent: 10, resetsAt: null }, secondary: null } } },
  { when: `K1. Dave: “${KEPT[0]}”`, say: script("K1", "K2") },
  { when: `K1. Burglar: “${KEPT[1]}”`, say: script("K2", "K1") },
  { when: "The pitch they picked", say: script("", "") },
  { when: "# The takes", say: together().script },
  { when: "# The script, part by part", say: together().cut },
  { when: "The line\n", say: MORE_LINES },
  { when: "What you heard, with rough times", say: { story: STORY, findings: [] } },
  { when: "Every shot", say: { findings: [{ from: "0:01:00", to: "0:02:00", severity: "medium", what: "The door holds too long.", evidence: "Two seconds after the question, nobody has moved." }] } },
  { when: "What is said, with rough times", say: { findings: [] } },
  { tool: "claude", say: PITCHES.claude },
  { tool: "codex", say: PITCHES.codex },
  { tool: "agy", say: PITCHES.agy },
];
