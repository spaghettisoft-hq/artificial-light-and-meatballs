import { OsVoice } from "../../voice/os-voice.ts";
import type { VoiceAdapter } from "../adapters.ts";

export const adapter: VoiceAdapter = { does: ["tts"], voice: () => new OsVoice() };
