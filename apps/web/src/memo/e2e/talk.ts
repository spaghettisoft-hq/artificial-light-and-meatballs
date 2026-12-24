import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type BrowserContext, expect, type Page } from "../../test/browser";
import { PAUSED, SAID } from "./said";

export const URL_ = () => process.env.ALM_E2E_URL ?? "";

declare global {
  interface Window {
    /** Says one of the phrases, and after those the ones with pauses, into the pretend microphone, and resolves at the end of its last word. */
    speak: (index: number) => Promise<void>;
    /** Whether the page holds the microphone. */
    isOpen: () => boolean;
    sessionType: () => string;
  }
}

/** Puts a stream with a scratch voice in it where the microphone would be. It never reaches the speakers. */
export async function pretend(context: BrowserContext): Promise<void> {
  const files = [...SAID.map((_, index) => `${index}.wav`), ...PAUSED.map((_, index) => `paused-${index}.wav`)];
  const voices = files.map((file) => readFileSync(join(process.env.ALM_E2E_VOICES ?? "", file)).toString("base64"));
  await context.addInitScript((files) => {
    localStorage.setItem("alm.writers", "off");
    sessionStorage.setItem("alm.launched", "1");
    let into: MediaStreamAudioDestinationNode | undefined;
    const sessionType = () => (navigator as unknown as { audioSession: { type: string } }).audioSession.type;
    window.sessionType = sessionType;
    window.isOpen = () => into?.stream.getAudioTracks().some(({ readyState }) => readyState === "live") ?? false;
    window.speak = async (index) => {
      if (!into) throw new Error("Nobody is listening.");
      const { context: audio } = into;
      const source = new AudioBufferSourceNode(audio, { buffer: await audio.decodeAudioData(Uint8Array.from(atob(files[index] ?? ""), (letter) => letter.charCodeAt(0)).buffer) });
      source.connect(into);
      source.start();
      await new Promise((done) => (source.onended = done));
    };
    // As in Safari and the Mac app: a page that plays a film has no microphone.
    if (!("audioSession" in navigator)) Object.defineProperty(navigator, "audioSession", { value: { type: "auto" } });
    const devices = { getUserMedia: async () => {
      if (sessionType() === "playback") throw new DOMException("AudioSession category is not compatible with audio capture.", "InvalidStateError");
      const audio = new AudioContext();
      into = audio.createMediaStreamDestination();
      void audio.resume();
      return into.stream;
    } };
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: devices });
  }, voices);
}

/** Everything the browser runs, at once, as when the power goes. */
export function kill(profile: string): void {
  for (const pid of execFileSync("pgrep", ["-f", profile], { encoding: "utf8" }).trim().split("\n")) {
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // It went down with its parent.
    }
  }
}

export const box = (page: Page) => page.getByRole("textbox", { name: "A new idea" });

export async function open(page: Page): Promise<void> {
  await page.goto(URL_());
  await expect(box(page)).toBeVisible();
}
