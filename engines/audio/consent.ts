import { REFERENCE } from "./manifest.ts";

/** Nobody has said that the person in a recording agrees. `message` is a plain sentence. */
export class NoConsent extends Error {
  override name = "NoConsent";
  constructor(message = "ALM copies a voice only once you say that the person in the recording agreed to it.") {
    super(message);
  }
}

/** Refuses to copy a voice without a yes. Every step on the way to a model asks this again, and only a plain `true` is one. */
export function checkConsent(line: { [REFERENCE]?: unknown; consentVerified?: unknown }): void {
  if (line[REFERENCE] !== undefined && line.consentVerified !== true) throw new NoConsent();
}

type Reference = { name: string; media: string; rights: string; silentOnly: boolean; workspace: string };

/** Why a recording can't lend its voice to a film of this workspace, or nothing when it can. The server asks the same before a job starts. */
export function whatForbids({ name, media, rights, silentOnly, workspace }: Reference, filmWorkspace: string | undefined): string | undefined {
  if (media !== "audio" && media !== "video") return `${name} has no voice in it.`;
  if (rights === "blocked") return `${name} is blocked, so nobody copies a voice from it.`;
  if (silentOnly) return `${name} is a clip without its sound, so nobody copies a voice from it.`;
  if (workspace === "private" && filmWorkspace !== "private") return `${name} is in your Private workspace, so its voice stays in a private film.`;
  return undefined;
}
