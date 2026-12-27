import { REFERENCE } from "./manifest.ts";

/** Nobody has said that the person in a recording agrees. `message` is a plain sentence. */
export class NoConsent extends Error {
  override name = "NoConsent";
  constructor(message = "ALM copies a voice only once you say that the person in the recording agreed to it.") {
    super(message);
  }
}

type Asked = { [REFERENCE]?: unknown; controls?: unknown; consentVerified?: unknown };

/**
 * Refuses to copy a voice without a yes. Every step on the way to a model asks this again, and only a plain `true` is one. It looks among
 * the controls too, so a recording in the wrong place is still somebody's.
 */
export function checkConsent({ [REFERENCE]: own, controls, consentVerified }: Asked): void {
  const inside = typeof controls === "object" && controls !== null ? (controls as Asked)[REFERENCE] : undefined;
  if ((own !== undefined || inside !== undefined) && consentVerified !== true) throw new NoConsent();
}

type Source = { name: string; rights: string; silentOnly: boolean; workspace: string };

/**
 * Why nothing with a sound may be made from this for a film of that workspace, or nothing when it may. It holds for a file and for
 * everything that was made from, which has the same people and the same sound in it. The server asks the same before a job starts.
 */
export function whatForbids({ name, rights, silentOnly, workspace }: Source, filmWorkspace: string | undefined): string | undefined {
  if (rights === "blocked") return `${name} is blocked, so ALM makes nothing from it.`;
  if (silentOnly) return `${name} may only be used without its sound, so ALM makes no sound with it.`;
  if (workspace === "private" && filmWorkspace !== "private") return `${name} is in your Private workspace, so it stays in a private film.`;
  return undefined;
}
