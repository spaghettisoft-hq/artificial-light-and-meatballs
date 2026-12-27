import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmWithRetry } from "../process.ts";
import { runProgram } from "../tools/program.ts";
import { type Line, type TtsAdapter, voiceFor } from "./adapter.ts";
import { fromWav, type Sound } from "./sound.ts";

/** macOS voices that every Mac has, by the start of their names. The rest of a name is in the Mac's own language. */
const MAC_VOICES: Readonly<Record<string, string>> = {
  af_heart: "Samantha", af_bella: "Sandy", af_aoede: "Flo", af_kore: "Shelley", af_nicole: "Kathy", bf_emma: "Shelley", bf_isabella: "Flo",
  am_michael: "Reed", am_puck: "Rocko", am_fenrir: "Eddy", am_onyx: "Ralph", bm_george: "Daniel", bm_fable: "Reed", bm_lewis: "Rocko",
};
/** Words a minute at speed 1, about as fast as Kokoro. */
const MAC_PACE = 175;

/** Reads the line from its input and the rest from its environment, so nothing somebody wrote is ever run. */
const WINDOWS_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$line = (New-Object IO.StreamReader([Console]::OpenStandardInput(), [Text.Encoding]::UTF8)).ReadToEnd()
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
try { $speech.SelectVoiceByHints($env:ALM_VOICE_GENDER, 'Adult', 0, $env:ALM_VOICE_CULTURE) } catch { }
$speech.Rate = [int]$env:ALM_VOICE_RATE
$speech.SetOutputToWaveFile($env:ALM_VOICE_FILE)
$speech.Speak($line)
$speech.Dispose()
`;

/** The voices that come with macOS and Windows. Nothing to download, and nothing stays loaded. */
export class OsVoice implements TtsAdapter {
  /** The names this Mac has for its English voices, such as `Reed (English (UK))`. */
  private installed: { name: string; locale: string }[] = [];

  async load(): Promise<void> {
    if (process.platform === "win32") return;
    if (process.platform !== "darwin") throw new Error("This system has no voices of its own that ALM can use.");
    this.installed = macVoices((await runProgram("/usr/bin/say", ["-v", "?"])).toString("utf8"));
  }

  /** They never get faster. */
  async warm(): Promise<void> {}

  async speak(line: Line): Promise<Sound> {
    const folder = await mkdtemp(join(tmpdir(), "alm-voice-"));
    const file = join(folder, "line.wav");
    try {
      if (process.platform === "win32") {
        const env = { ...windowsVoice(line), ALM_VOICE_FILE: file };
        const system = process.env.SystemRoot || "C:\\Windows";
        await runProgram(join(system, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_SCRIPT], { env, input: line.text });
      } else {
        const name = this.macVoice(line.voice);
        const pace = String(Math.round(MAC_PACE * line.speed));
        await runProgram("/usr/bin/say", [...(name ? ["-v", name] : []), "-r", pace, "-o", file, "--file-format=WAVE", "--data-format=LEI16@24000", "-f", "-"], { input: line.text });
      }
      return fromWav(await readFile(file));
    } finally {
      await rmWithRetry(folder, { recursive: true });
    }
  }

  async close(): Promise<void> {}

  /** Nothing means the voice this Mac was set to. */
  private macVoice(id: string): string | undefined {
    const locale = id.startsWith("b") ? "en_GB" : "en_US";
    const wanted = voiceFor(MAC_VOICES, id) ?? "";
    const english = this.installed.filter((one) => one.locale === locale);
    return (english.find(({ name }) => name === wanted || name.startsWith(`${wanted} (`)) ?? english.find(({ name }) => name.startsWith("Samantha") || name.startsWith("Daniel")))?.name;
  }
}

/** Reads the list that `say -v ?` prints. Names have spaces in them, and two or more end one. */
export function macVoices(list: string): { name: string; locale: string }[] {
  return list.split("\n").flatMap((line) => {
    const [, name, locale] = /^(.+?)\s+([a-z]{2,3}_[A-Z0-9]{2,3})\s+#/.exec(line) ?? [];
    return name && locale ? [{ name, locale }] : [];
  });
}

/** What the script asks Windows for. Its rate goes from -10 to 10, and 10 is three times as fast. */
export function windowsVoice({ voice, speed }: Line): Record<string, string> {
  return {
    ALM_VOICE_GENDER: voice[1] === "m" ? "Male" : "Female",
    ALM_VOICE_CULTURE: voice.startsWith("b") ? "en-GB" : "en-US",
    ALM_VOICE_RATE: String(Math.max(-10, Math.min(10, Math.round((10 * Math.log(speed)) / Math.log(3))))),
  };
}
