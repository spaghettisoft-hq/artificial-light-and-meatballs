import type { Film } from "../../film";
import { SCORE_TRACK, type TrackSetting, trackLevels } from "../../film";
import { dbToGain, scoreChannel } from "./plan";

/** Long enough not to click, short enough to feel instant. */
export const SWITCH_SECONDS = 0.03;

type Ramp = { from: number; to: number; start: number };

function rampValue({ from, to, start }: Ramp, time: number): number {
  const done = Math.min(1, Math.max(0, (time - start) / SWITCH_SECONDS));
  return from + (to - from) * done;
}

/**
 * The gain stages. Sound flows clip → channel → master, and music passes through
 * `duck` on the way. Works on an offline context too, which is how it is tested.
 */
export class Mixer {
  readonly master: GainNode;
  readonly duck: GainNode;
  private readonly channels = new Map<string, GainNode>();
  private readonly scoreBus: GainNode;

  constructor(readonly context: BaseAudioContext) {
    this.master = context.createGain();
    this.duck = context.createGain();
    this.scoreBus = context.createGain();
    this.scoreBus.connect(this.duck);
    this.duck.connect(this.master);
    this.master.connect(context.destination);
  }

  /** WebKit can answer NaN in the instant a context wakes up. */
  private get now(): number {
    return this.context.currentTime || 0;
  }

  /** Where a sound on this channel plugs in. */
  channel(id: string): GainNode {
    let node = this.channels.get(id);
    if (!node) {
      node = this.context.createGain();
      node.gain.value = 0;
      node.connect(this.master);
      this.channels.set(id, node);
    }
    return node;
  }

  /** Makes the desk match the film and what the director has muted, soloed or chosen. */
  apply(
    film: Film,
    settings: ReadonlyMap<string, TrackSetting>,
    activeScore: string | null,
    time = this.now,
  ): void {
    const levels = trackLevels(film, settings);
    const gain = (id: string): number => {
      const level = levels.get(id) ?? null;
      return level === null ? 0 : dbToGain(level);
    };
    this.ramp(this.scoreBus.gain, gain(SCORE_TRACK), time);
    const live = new Set<string>();
    for (const { id, role } of film.tracks) {
      const node = this.route(id, role === "music" ? this.duck : this.master);
      this.ramp(node.gain, gain(id), time);
      live.add(id);
    }
    for (const { id } of film.scores) {
      const node = this.route(scoreChannel(id), this.scoreBus);
      this.ramp(node.gain, id === activeScore ? 1 : 0, time);
      live.add(scoreChannel(id));
    }
    for (const [id, node] of this.channels) {
      if (live.has(id)) continue;
      node.disconnect();
      this.channels.delete(id);
      this.outputs.delete(id);
    }
  }

  setVolume(level: number): void {
    this.ramp(this.master.gain, level, this.now);
  }

  /** Moves to a level in a straight line from wherever it is, so nothing clicks. */
  private ramp(param: AudioParam, level: number, time: number): void {
    const last = this.ramps.get(param);
    if (last?.to === level) return;
    // Our own record is exact. `param.value` lags, and means nothing for a future time.
    const from = last ? rampValue(last, time) : level;
    this.ramps.set(param, { from, to: level, start: time });
    param.cancelScheduledValues(time);
    param.setValueAtTime(from, time);
    if (from !== level) param.linearRampToValueAtTime(level, time + SWITCH_SECONDS);
  }

  private readonly ramps = new WeakMap<AudioParam, Ramp>();
  private readonly outputs = new Map<string, AudioNode>();

  private route(id: string, output: AudioNode): GainNode {
    const node = this.channel(id);
    if (this.outputs.get(id) !== output) {
      node.disconnect();
      node.connect(output);
      this.outputs.set(id, output);
    }
    return node;
  }
}
