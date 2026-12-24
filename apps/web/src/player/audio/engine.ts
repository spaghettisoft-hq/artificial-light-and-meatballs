import { claimSpeakers } from "../../media/audio-session";
import type { Film, Media, TrackSetting } from "../../film";
import type { MasterClock } from "../clock";
import type { Pass } from "../transport";
import type { Peaks } from "../../media/loudness";
import { BufferStore } from "./buffers";
import { Mixer } from "./mixer";
import { duckLevel, duckPoints, placedSounds, planVoices, scoreChannel } from "./plan";
import { VoicePool } from "./voices";

/** How far ahead sounds are placed on the clock, and how far ahead files are fetched. */
const PLACE_SECONDS = 6;
const FETCH_SECONDS = 30;
/** Leaves the audio thread time to pick up a new sound before it is due. */
const SAFETY_SECONDS = 0.012;
const FETCHES_AT_ONCE = 3;
const FIRST_SECONDS = 6;
/** Ranks for fetching. Below `LATER` will be heard soon. */
const LATER = 1e9;
const WAVEFORM_ONLY = 2e9;

/** All sound. Silent and harmless until the first gesture unlocks it. */
export class AudioEngine {
  readonly buffers = new BufferStore();
  private mixer: Mixer | undefined;
  private voices: VoicePool | undefined;
  private context: AudioContext | undefined;
  private film: Film | undefined;
  private sounds: ReturnType<typeof placedSounds> = [];
  private passes: readonly Pass[] = [];
  private settings = new Map<string, TrackSetting>();
  private score: string | null = null;
  private level = 1;
  private ducked = "";
  private position = 0;

  /** Runs once, when there is a desk to listen in on. */
  onDesk: (output: AudioNode) => void = () => undefined;

  constructor(
    private readonly clock: MasterClock,
    private readonly urlOf: (film: Film, assetId: string) => string | undefined,
    private readonly peaksUrl: (media: Media, assetId: string) => string,
  ) {
    this.buffers.onLoad = () => {
      this.applyMix();
      this.pump();
    };
  }

  /** Must first run inside a click, tap or key press. Safe to call again. */
  unlock(): void {
    if (typeof AudioContext === "undefined") return;
    if (!this.context) {
      claimSpeakers();
      const context = new AudioContext({ latencyHint: "interactive" });
      this.context = context;
      this.mixer = new Mixer(context);
      this.voices = new VoicePool(this.mixer);
      this.clock.attach(context);
      this.mixer.setVolume(this.level);
      this.applyMix();
      this.onDesk(this.mixer.master);
    }
    // Safari also reports "interrupted", after a phone call.
    if (this.context.state !== "running") void this.context.resume().catch(() => undefined);
  }

  get unlocked(): boolean {
    return this.context?.state === "running";
  }

  /** The final mix, for meters and tests. */
  get output(): AudioNode | undefined {
    return this.mixer?.master;
  }

  /** Files still being fetched or decoded. */
  get loading(): number {
    return this.requested.size;
  }

  get activeVoices(): number {
    return this.voices?.size ?? 0;
  }

  setFilm(film: Film, score: string | null): void {
    this.film = film;
    this.sounds = placedSounds(film);
    this.score = score;
    this.ducked = "";
    this.applyMix();
  }

  setScore(score: string | null): void {
    this.score = score;
    this.applyMix();
    this.pump();
  }

  setTracks(settings: ReadonlyMap<string, TrackSetting>): void {
    this.settings = new Map(settings);
    this.applyMix();
  }

  setVolume(level: number): void {
    this.level = level;
    this.mixer?.setVolume(level);
  }

  /** Sets what is playing. No passes means silence. */
  setPasses(passes: readonly Pass[], position: number): void {
    this.passes = passes;
    this.position = position;
    this.pump();
  }

  /** Tops up everything that is due soon. Cheap, and safe to call at any time. */
  pump(position = this.position): void {
    this.position = position;
    this.fetchAhead();
    const { film, voices, passes } = this;
    if (!film || !voices) return;
    if (!passes.length || !this.clock.running) {
      voices.stopAll(this.clock.now());
      return;
    }
    const now = this.clock.now() + SAFETY_SECONDS;
    const url = (assetId: string): string | undefined => this.urlOf(film, assetId);
    const wanted = planVoices(this.sounds, passes, now, now + PLACE_SECONDS, url);
    voices.reconcile(wanted, now, (one) => this.buffers.get(one));
    this.placeDucks(film, passes, now);
  }

  /** The waveform the worker measured, or our own once the sound has been decoded. */
  peaks(media: Media, assetId: string): Peaks | undefined {
    const stored = media.peaks && this.buffers.peaks(this.peaksUrl(media, assetId));
    const url = this.film && this.urlOf(this.film, assetId);
    return stored || (url === undefined ? undefined : this.buffers.peaks(url));
  }

  dispose(): void {
    this.voices?.stopAll(this.clock.now());
    this.film = undefined;
    this.buffers.dispose();
    void this.context?.close().catch(() => undefined);
    this.context = undefined;
    this.mixer = undefined;
    this.voices = undefined;
  }

  private applyMix(): void {
    if (!this.film || !this.mixer) return;
    this.mixer.apply(this.film, this.settings, this.readyScore(this.film));
  }

  private lastScore: string | null = null;

  /** Keeps the old score going until the new one can take over, so there is never a hole. */
  private readyScore(film: Film): string | null {
    const score = film.scores.find(({ id }) => id === this.score);
    const url = score && this.urlOf(film, score.assetId);
    if (!url || this.buffers.settled(url)) this.lastScore = this.score;
    return this.lastScore;
  }

  private placeDucks(film: Film, passes: readonly Pass[], now: number): void {
    const plan = passes.map(({ id }) => id).join();
    if (plan === this.ducked || !this.mixer) return;
    this.ducked = plan;
    const { gain } = this.mixer.duck;
    gain.cancelScheduledValues(now);
    const current = passes[0];
    if (!current) return;
    const frame = current.from + (now - current.start) * current.fps * current.rate;
    let level = duckLevel(film, frame);
    // Carry on from the curve, unless we have landed somewhere new.
    const landed = Math.abs(gain.value - level) > 0.1;
    gain.setValueAtTime(landed ? gain.value : level, now);
    if (landed) gain.linearRampToValueAtTime(level, now + 0.03);
    for (const pass of passes) {
      for (const point of duckPoints(film, pass)) {
        if (point.time < now + 0.05) continue;
        if (point.level === level) gain.setValueAtTime(level, point.time);
        else gain.linearRampToValueAtTime(point.level, point.time);
        level = point.level;
      }
    }
  }

  /**
   * Fetches in the order it will be heard. Other scores and far-off lines wait until
   * everything near is ready, because Safari takes half a second to decode a long score.
   */
  private fetchAhead(): void {
    const { film } = this;
    if (!film) return;
    const keep = new Set<string>();
    const queue: Array<{ url: string; rank: number }> = [];
    for (const sound of this.sounds) {
      const url = this.urlOf(film, sound.assetId);
      if (!url) continue;
      const rank = this.rank(sound, film);
      if (rank < LATER) keep.add(url);
      // Far away, so the waveform is all we need for now.
      const media = film.media[sound.assetId];
      const enough = rank >= WAVEFORM_ONLY && media !== undefined && this.hasWave(media, sound.assetId);
      if (!enough && !this.buffers.settled(url)) queue.push({ url, rank });
    }
    queue.sort((a, b) => a.rank - b.rank);
    const urgent = queue.some(({ rank }) => rank < LATER);
    for (const { url, rank } of queue) {
      if (this.requested.size >= FETCHES_AT_ONCE || (urgent && rank >= LATER)) break;
      if (this.requested.has(url)) continue;
      this.requested.add(url);
      void this.buffers.load(url).finally(() => {
        this.requested.delete(url);
        this.fetchAhead();
      });
    }
    this.buffers.trim(keep);
  }

  /** True once there is a waveform, or one is on its way. */
  private hasWave(media: Media, assetId: string): boolean {
    if (this.peaks(media, assetId)) return true;
    if (!media.peaks) return false;
    const url = this.peaksUrl(media, assetId);
    if (this.buffers.noPeaks.has(url)) return false;
    if (!this.askedPeaks.has(url)) {
      this.askedPeaks.add(url);
      void this.buffers.loadPeaks(url);
    }
    return true;
  }

  private readonly askedPeaks = new Set<string>();

  /** Lower is sooner. */
  private rank(sound: { at: number; frames: number; channel: string }, film: Film): number {
    // A long score takes a while to decode, so the lines about to be said go first.
    if (sound.channel === scoreChannel(this.score ?? "")) return FIRST_SECONDS * film.fps;
    if (sound.channel.startsWith(scoreChannel(""))) return LATER;
    const over = sound.at + sound.frames < this.position;
    if (over || sound.at > this.position + FETCH_SECONDS * film.fps) return WAVEFORM_ONLY + sound.at;
    return Math.max(0, sound.at - this.position);
  }

  private readonly requested = new Set<string>();
}
