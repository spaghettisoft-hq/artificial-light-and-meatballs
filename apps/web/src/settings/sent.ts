import type { ProviderInfo } from "../protocol/providers";

/** What somebody online can be sent, by what they do in a film. */
const SENT = {
  write: "ideas, scripts and notes",
  look: "pictures from your films",
  draw: "what each scene says and every picture that goes along, such as people, places, products and photos of real people",
  film: "what each shot says and the pictures, photos and clips that go along",
  speak: "the lines they say",
} as const;
export type Work = keyof typeof SENT;

/** Who puts a photo into words. `photo` in the worker's `agents/models.ts` is this one. */
const DESCRIBES = "codex";

/** What a provider can do in a film, by its entry in the registry. */
export function worksOf({ capabilities, auth, billing }: ProviderInfo): Work[] {
  const can = (...all: string[]) => all.every((one) => capabilities.includes(one));
  return [
    ...(can("text", "json") ? (["write"] as const) : []),
    // Only the models on a subscription are in the crew. An API writes, and is shown nothing.
    ...(can("images") && auth.kind === "cli" ? (["look"] as const) : []),
    ...(can("draw") && billing !== "quoted" ? (["draw"] as const) : []),
    ...(can("video") ? (["film"] as const) : []),
    ...(can("tts") ? (["speak"] as const) : []),
  ];
}

/**
 * Says what leaves this computer, before the director chooses or connects somebody. `works` is what they are chosen for.
 * Without it, it is everything they can do.
 */
export function sentTo(info: ProviderInfo, name = info.label, works: readonly Work[] = worksOf(info)): string {
  if (info.isLocal) return "Runs on this computer. Nothing you give it leaves.";
  const [first, ...rest] = works.map((work) => SENT[work]);
  const list = rest.length === 0 ? first : `${[first, ...rest.slice(0, -1)].join("; ")}; and ${rest.at(-1)}`;
  // Before somebody is drawn from a photo, ChatGPT says in words what it shows, whoever draws.
  const alsoSeen = works.includes("draw") && info.id !== DESCRIBES ? " ChatGPT is shown photos of people too, to describe them." : "";
  return `Online. ${name} is sent ${list}.${alsoSeen} Nothing from a Private film.`;
}
