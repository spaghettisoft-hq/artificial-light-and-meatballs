import { hushAll, isAloud, isUnknown, listenToOwn, type Source } from "../media/own-sound";
import ear from "./ear.worklet.js?url&no-inline";
import { type Hearing, type Microphone, openMicrophone } from "./microphone";
import { OwnVoice, Room } from "./own";
import { Resampler } from "./sound";

/** What it has learned about this room and these speakers stays for as long as the page is open. */
const room = new Room();
let isWatching = false;
/** Other speakers, or a headset, come back in another way. They can change while no microphone is on, so this never ends. */
function watchDevices(): void {
  if (isWatching) return;
  isWatching = true;
  navigator.mediaDevices?.addEventListener?.("devicechange", () => room.forget());
}

/** A microphone that hears him and not ALM. When he talks over it, all that plays stops. */
export async function openEar({ onSound, onOver, onLost }: Hearing & { onOver: (isOver: boolean) => void }): Promise<Microphone> {
  const voice = new OwnVoice(room, { onHim: hushAll, isAloud, isUnknown });
  const leave = listenToOwn({ hear: (source) => tap(source, voice), onHush: () => voice.cutIn() });
  watchDevices();
  let wasOver = false;
  const hand = (sound: Int16Array<ArrayBuffer>) => {
    if (sound.length > 0) onSound(sound);
  };
  try {
    const microphone = await openMicrophone({
      onLost,
      onSound: (samples) => {
        hand(voice.hear(samples));
        if (voice.isOver !== wasOver) onOver((wasOver = voice.isOver));
      },
    });
    return {
      stop: async () => {
        await microphone.stop();
        leave();
        hand(voice.finish());
      },
    };
  } catch (error) {
    leave();
    throw error;
  }
}

/** Listens in on something that plays, and changes nothing about it. */
function tap(source: Source, voice: OwnVoice): () => void {
  const { node } = source;
  if (!node || typeof AudioWorkletNode === "undefined") return () => undefined;
  const context = node.context as AudioContext;
  let copy: AudioWorkletNode | undefined;
  let isOver = false;
  context.audioWorklet.addModule(ear).then(
    () => {
      if (isOver) return;
      copy = new AudioWorkletNode(context, "alm-ear", { channelCount: 1, channelCountMode: "explicit" });
      const resampler = new Resampler(context.sampleRate);
      copy.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => data && voice.play(source, resampler.next(data));
      node.connect(copy);
      // Safari only runs what leads somewhere. It hands on silence.
      copy.connect(context.destination);
    },
    () => undefined,
  );
  return () => {
    isOver = true;
    if (!copy) return;
    copy.port.onmessage = null;
    node.disconnect(copy);
    copy.disconnect();
  };
}
