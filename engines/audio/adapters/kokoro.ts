import { Kokoro } from "../../voice/kokoro.ts";
import type { VoiceAdapter } from "../adapters.ts";

export const adapter: VoiceAdapter = { does: ["tts"], voice: ({ voices, phonemizer }) => new Kokoro(voices, phonemizer) };
