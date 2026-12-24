import type { ScratchVoice } from "../film";

export type Request = { projectId: string | null; text: string; voice: ScratchVoice; attempt: number };

/** A UUID made from what is asked for, so asking twice is asking once. */
export async function jobIdFor({ projectId, text, voice, attempt }: Request): Promise<string> {
  const name = JSON.stringify(["voice", projectId, voice.voiceId, voice.speed, text, attempt]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(name))).slice(0, 16);
  digest[6] = ((digest[6] ?? 0) & 0x0f) | 0x80;
  digest[8] = ((digest[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}
