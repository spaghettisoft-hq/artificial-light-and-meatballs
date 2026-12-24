import type { Mixer } from "./mixer";
import type { Voice } from "./plan";

/** Hides the edge when a sound is cut off or joined halfway. */
const EDGE_SECONDS = 0.008;
/** Two placements closer than this are the same sound. */
const SAME_SECONDS = 0.0015;

type Playing = { voice: Voice; source: AudioBufferSourceNode; edge: GainNode; fade: GainNode };

/**
 * Keeps what is sounding equal to what should be sounding. A sound whose timing did
 * not change is left alone, which is what lets an edit land while the film plays.
 */
export class VoicePool {
  private readonly playing = new Map<string, Playing>();

  constructor(private readonly mixer: Mixer) {}

  get size(): number {
    return this.playing.size;
  }

  reconcile(
    wanted: readonly Voice[],
    now: number,
    bufferOf: (url: string) => AudioBuffer | undefined,
  ): void {
    const free = new Map(this.playing);
    const missing: Voice[] = [];
    for (const voice of wanted) {
      const match = [...free].find(([, one]) => isSame(one.voice, voice));
      if (match) {
        free.delete(match[0]);
        this.moveEnd(match[1], voice, now);
      } else {
        missing.push(voice);
      }
    }
    for (const [key, one] of free) {
      if (one.voice.until <= now) continue; // Already over. `ended` clears it.
      this.playing.delete(key);
      this.stop(one, now);
    }
    for (const voice of missing) {
      const buffer = bufferOf(voice.url);
      if (buffer) this.start(voice, buffer, now);
    }
  }

  stopAll(now: number): void {
    for (const one of this.playing.values()) this.stop(one, now);
    this.playing.clear();
  }

  private start(voice: Voice, buffer: AudioBuffer, now: number): void {
    const { context } = this.mixer;
    const when = Math.max(voice.when, now);
    const late = when - voice.when;
    const offset = voice.offset + late * voice.rate;
    const length = voice.until - when;
    if (length <= 0 || offset >= buffer.duration) return;

    const source = context.createBufferSource();
    const fade = context.createGain();
    const edge = context.createGain();
    source.buffer = buffer;
    source.playbackRate.value = voice.rate;
    source.connect(fade).connect(edge).connect(this.mixer.channel(voice.channel));

    shape(fade.gain, voice, when);
    const joining = voice.elapsed + late > 0.001;
    edge.gain.setValueAtTime(joining ? 0 : 1, when);
    if (joining) edge.gain.linearRampToValueAtTime(1, when + EDGE_SECONDS);
    closeEdge(edge.gain, voice.until, when);

    source.start(when, offset);
    source.stop(voice.until);
    const key = `${voice.key}@${when}`;
    const one: Playing = { voice, source, edge, fade };
    this.playing.set(key, one);
    source.onended = () => {
      for (const node of [source, fade, edge]) node.disconnect();
      if (this.playing.get(key) === one) this.playing.delete(key);
    };
  }

  /** An edit further on changes when a long sound ends. That is no reason to restart it. */
  private moveEnd(one: Playing, voice: Voice, now: number): void {
    if (Math.abs(one.voice.until - voice.until) < SAME_SECONDS) return;
    one.voice = voice;
    one.edge.gain.cancelScheduledValues(now);
    one.edge.gain.setValueAtTime(1, now);
    closeEdge(one.edge.gain, voice.until, now);
    one.source.stop(voice.until);
  }

  private stop({ source, edge, voice }: Playing, now: number): void {
    if (voice.when > now) {
      source.stop();
      return;
    }
    const { gain } = edge;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(1, now);
    gain.linearRampToValueAtTime(0, now + EDGE_SECONDS);
    source.stop(now + EDGE_SECONDS);
  }
}

function closeEdge(gain: AudioParam, until: number, from: number): void {
  if (until - from <= EDGE_SECONDS * 2) return;
  gain.setValueAtTime(1, until - EDGE_SECONDS / 2);
  gain.linearRampToValueAtTime(0, until);
}

/** Where second 0 of the recording falls on the clock. Equal phase means equal sound. */
function phase(voice: Voice): number {
  return voice.when - voice.offset / voice.rate;
}

/** The same recording in the same place. Only the end may differ, if there is no fade on it. */
function isSame(a: Voice, b: Voice): boolean {
  const sameEnd = Math.abs(a.until - b.until) < SAME_SECONDS;
  return (
    (sameEnd || (a.fadeOut === 0 && b.fadeOut === 0)) &&
    a.url === b.url &&
    a.channel === b.channel &&
    a.rate === b.rate &&
    a.gain === b.gain &&
    a.fadeIn === b.fadeIn &&
    a.fadeOut === b.fadeOut &&
    Math.abs(phase(a) - phase(b)) < SAME_SECONDS
  );
}

/** The clip's own gain and fades, picked up partway through if it is joined late. */
function shape(gain: AudioParam, voice: Voice, when: number): void {
  const { fadeIn, fadeOut, until } = voice;
  const begin = voice.when - voice.elapsed;
  const inside = fadeIn > 0 ? Math.min(1, (when - begin) / fadeIn) : 1;
  gain.setValueAtTime(voice.gain * inside, when);
  if (inside < 1) gain.linearRampToValueAtTime(voice.gain, begin + fadeIn);
  if (fadeOut > 0) {
    const from = Math.max(when, until - fadeOut);
    gain.setValueAtTime(voice.gain * Math.min(1, (until - from) / fadeOut), from);
    gain.linearRampToValueAtTime(0, until);
  }
}
