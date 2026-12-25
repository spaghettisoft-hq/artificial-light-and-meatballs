// A file of its own. A sound thread can't read a page's modules, and Safari won't take one from inside the page.
import ear from "./ear.worklet.js?url&no-inline";
import { lendToMicrophone } from "../media/audio-session";
import { Resampler } from "./sound";

/** Why there is nothing to hear. */
export type NoMicrophone = "refused" | "missing" | "busy" | "unsupported";

export class MicrophoneError extends Error {
  override name = "MicrophoneError";
  constructor(readonly why: NoMicrophone) {
    super(why);
  }
}

export type Microphone = {
  /** Resolves once what he said until now has come through `onSound`, and the microphone is off. */
  stop: () => Promise<void> | void;
};

/**
 * What he has just said is still between the microphone and the page. Closed at once, a sound
 * that ended as he stopped got lost 7 times in 10 in Chromium, and wireless ones take longer.
 */
const ON_ITS_WAY_MS = 150;
/** A sound thread answers within a few milliseconds. One that is gone never does. */
const LAST_SOUND_MS = 250;

export type Hearing = {
  /** Comes about eight times a second. */
  onSound: (samples: Int16Array<ArrayBuffer>) => void;
  /** Somebody else took it: he pulled it out, or a call came in. It still has to be stopped. */
  onLost: () => void;
};

/**
 * Listens until it is stopped. Call it from a press or a key, or a phone won't allow it. Nothing is played,
 * and nothing listens longer than it takes for his last word to arrive.
 */
export async function openMicrophone({ onSound, onLost }: Hearing): Promise<Microphone> {
  // Absent where the page isn't on https, and in an app that never asked for it.
  if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined") throw new MicrophoneError("unsupported");
  // Made before anything is waited for, while the press still counts.
  const context = new AudioContext();
  const giveBack = lendToMicrophone();
  let stream: MediaStream | undefined;
  let node: AudioWorkletNode | undefined;
  let isOpen = true;
  let allCame: () => void = () => undefined;
  // A phone may count a finger as a press only once it is lifted.
  const wake = () => void context.resume().catch(() => undefined);
  window.addEventListener("pointerup", wake, { once: true });
  const stop = async () => {
    if (!isOpen) return;
    isOpen = false;
    window.removeEventListener("pointerup", wake);
    // Without one it never got as far as listening.
    const port = node?.port;
    if (port) await new Promise((resolve) => setTimeout(resolve, ON_ITS_WAY_MS));
    for (const track of stream?.getTracks() ?? []) track.stop();
    if (port) {
      await new Promise<void>((resolve) => {
        allCame = resolve;
        setTimeout(resolve, LAST_SOUND_MS);
        port.postMessage("stop");
      });
      port.onmessage = null;
    }
    void context.close();
    giveBack();
  };
  try {
    const loaded = context.audioWorklet.addModule(ear);
    loaded.catch(() => undefined);
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    await loaded;
    // Not waited for. Where a key doesn't count as a press, it starts because the microphone is on.
    context.resume().catch(() => undefined);
  } catch (error) {
    void stop();
    throw new MicrophoneError(reasonFor(error));
  }
  node = new AudioWorkletNode(context, "alm-ear", { channelCount: 1, channelCountMode: "explicit" });
  const resampler = new Resampler(context.sampleRate);
  node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
    if (data) onSound(resampler.next(data));
    else allCame();
  };
  context.createMediaStreamSource(stream).connect(node);
  // Safari only runs what leads somewhere. The node hands on silence.
  node.connect(context.destination);
  for (const track of stream.getAudioTracks()) {
    track.addEventListener("ended", () => {
      if (isOpen) onLost();
    });
  }
  return { stop };
}

/** Asks whether ALM may use the microphone, and lets go of it at once. Nothing is recorded, and nobody listens. */
export async function askForMicrophone(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia) throw new MicrophoneError("unsupported");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const track of stream.getTracks()) track.stop();
  } catch (error) {
    throw new MicrophoneError(reasonFor(error));
  }
}

function reasonFor(error: unknown): NoMicrophone {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") return "refused";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "missing";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  return "unsupported";
}
