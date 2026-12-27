import { Piper } from "../../voice/piper.ts";
import type { VoiceAdapter } from "../adapters.ts";

export const adapter: VoiceAdapter = { does: ["tts"], voice: ({ voices, phonemizer }) => new Piper(voices, phonemizer) };
