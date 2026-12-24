/** Middle of the frame. Landing on the edge shows the frame before in WebKit. */
const MIDDLE = 0.5;
/** Give up waiting for a frame callback after this. Paused WebKit sometimes never calls. */
const CALLBACK_MS = 80;

/**
 * WebKit can drop a seek and never say so, which would leave the wrong picture up for good.
 * After this long, ask again. If that does nothing either, open the file afresh.
 */
const LOST_MS = 900;

/** Closer than this many frames, leave well alone. */
const DRIFT_START_FRAMES = 0.35;
const DRIFT_STOP_FRAMES = 0.1;
/** How much to bend speed. The eye does not notice. */
const BEND = 0.06;
const BIG_BEND = 0.14;
const BIG_DRIFT_FRAMES = 2.5;
const JUMP_SECONDS = 0.3;
/** A video that has just started takes this long to find its feet. */
const SETTLE_MS = 120;

/**
 * How many frames behind `currentTime` the glass is. Half a frame or so in WebKit, and
 * next to nothing in Chrome. It belongs to the browser, so every slot shares what it learns.
 */
let displayLag = 0;

type SoundTracks = Iterable<{ enabled: boolean }> & { onaddtrack: (() => void) | null };

/**
 * Switches off the file's own sound, which nobody hears anyway. On an iPhone a muted video that
 * still has a sound track starts a third of a second late, and stops for a quarter of a second
 * at every change of speed. Safari adds the track after `loadedmetadata`, so wait for it.
 */
function dropSound(element: HTMLVideoElement): void {
  const tracks = (element as HTMLVideoElement & { audioTracks?: SoundTracks }).audioTracks;
  if (!tracks) return;
  tracks.onaddtrack = () => {
    for (const track of tracks) track.enabled = false;
  };
}

/**
 * One video element. It can park on an exact frame, or follow a moving target.
 * It is always muted: every sound goes through Web Audio.
 */
export class VideoSlot {
  readonly element: HTMLVideoElement;
  assetId = "";
  url = "";
  /** The frame it is parked on or heading for, while paused. */
  parked: number | undefined;
  /** Runs each time a new frame is ready to be seen. */
  onPicture: (() => void) | undefined;

  private fps = 24;
  private target: number | undefined;
  private seeking = false;
  private playing = false;
  private arrived = false;
  private drift = 0;
  /** Change of speed in force, as a fraction. */
  private bend = 0;
  private presented: number | undefined;
  private watch = 0;
  private startedAt = 0;
  private jumpedAt = 0;
  private fallback: ReturnType<typeof setTimeout> | undefined;
  private lost: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new AbortController();

  constructor(document: Document) {
    const element = document.createElement("video");
    element.muted = true;
    element.defaultMuted = true;
    element.playsInline = true;
    element.preload = "auto";
    element.disablePictureInPicture = true;
    element.setAttribute("disableremoteplayback", "");
    element.className = "alm-layer alm-video";
    element.tabIndex = -1;
    this.element = element;
    dropSound(element);
    const { signal } = this.listeners;
    element.addEventListener("loadedmetadata", () => this.seekNow(), { signal });
    element.addEventListener("seeked", () => this.landed(), { signal });
    element.addEventListener("error", () => this.landed(), { signal });
  }

  /** True when what the element shows is what was asked for. */
  get ready(): boolean {
    return this.arrived && this.element.readyState >= 2;
  }

  get failed(): boolean {
    return this.element.error !== null;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** File position now, in film frames. */
  get mediaFrame(): number {
    return this.element.currentTime * this.fps;
  }

  /** The last frame the browser says it put on screen, where it can tell us. */
  get presentedFrame(): number | undefined {
    return this.presented;
  }

  load(assetId: string, url: string, fps: number, poster: string | undefined): void {
    this.fps = fps;
    if (this.url === url) return;
    this.pause();
    this.assetId = assetId;
    this.url = url;
    this.arrived = false;
    this.seeking = false;
    this.parked = undefined;
    this.target = undefined;
    this.presented = undefined;
    if (poster) this.element.poster = poster;
    else this.element.removeAttribute("poster");
    this.element.src = url;
    this.element.load();
  }

  /** Stops on an exact frame. Fast calls collapse to the latest one. */
  park(frame: number): void {
    const whole = Math.floor(frame);
    if (this.playing) this.pause();
    if (this.parked === whole) return;
    this.parked = whole;
    this.arrived = false;
    this.target = (whole + MIDDLE) / this.fps;
    this.guard(0);
    if (!this.seeking) this.seekNow();
  }

  play(rate: number): void {
    // Once it is moving, `follow` owns the speed.
    if (this.playing) return;
    this.setRate(rate);
    this.playing = true;
    this.parked = undefined;
    this.drift = 0;
    this.bend = 0;
    this.startedAt = performance.now();
    this.element.play().catch(() => {
      // Paused again before it began, or blocked in Low Power Mode. Follow by seeking.
      if (this.element.paused) this.playing = false;
    });
    this.watchFrames();
  }

  pause(): void {
    this.playing = false;
    this.element.pause();
    this.stopWatching();
  }

  /**
   * Keeps the file in step with the clock. A small error gets one fixed change of speed,
   * held until it is gone. Adjusting speed every tick would stall WebKit's picture.
   */
  follow(frame: number, rate: number): number {
    this.learnLag(rate);
    const error = this.mediaFrame - displayLag - frame;
    // A jump that never lands must not stop it from ever following again.
    if (this.seeking && performance.now() - this.jumpedAt > LOST_MS) this.seeking = false;
    if (this.seeking || this.element.readyState < 2) return error;
    if (Math.abs(error) > JUMP_SECONDS * this.fps) {
      this.seeking = true;
      this.jumpedAt = performance.now();
      this.target = undefined;
      this.bend = 0;
      this.element.currentTime = Math.max(0, (frame + 0.08 * this.fps * rate) / this.fps);
      return error;
    }
    // It is where it should be. One that starts on its file's first frame gets here without a seek.
    this.arrived = true;
    const settling = performance.now() - this.startedAt < SETTLE_MS;
    this.drift = settling ? error : this.drift + (error - this.drift) * 0.2;
    const size = Math.abs(this.drift);
    const passed = Math.sign(this.drift) === Math.sign(this.bend) || size < DRIFT_STOP_FRAMES;
    if (this.bend !== 0 && passed) this.bend = 0;
    if (this.bend === 0 && !settling && size > DRIFT_START_FRAMES) {
      this.bend = -Math.sign(this.drift) * (size > BIG_DRIFT_FRAMES ? BIG_BEND : BEND);
    }
    this.setRate(rate * (1 + this.bend));
    return error;
  }

  private learnLag(rate: number): void {
    if (this.presented === undefined || rate !== 1 || this.seeking || !this.playing) return;
    // In perfect step this averages half a frame.
    const lag = this.mediaFrame - this.presented - 0.5;
    if (lag > -1 && lag < 2.5) displayLag += (lag - displayLag) * 0.01;
    displayLag = Math.min(1, Math.max(-0.5, displayLag));
  }

  dispose(): void {
    clearTimeout(this.lost);
    this.listeners.abort();
    this.pause();
    this.onPicture = undefined;
    // Lets go of the decoder at once, which matters on a phone.
    this.element.removeAttribute("src");
    this.element.load();
    this.element.remove();
  }

  private setRate(rate: number): void {
    const rounded = Math.round(rate * 1000) / 1000;
    if (Math.abs(this.element.playbackRate - rounded) > 0.0005) this.element.playbackRate = rounded;
  }

  /** Makes sure the parked frame really comes. Each frame asked for starts the wait again. */
  private guard(tries: number): void {
    clearTimeout(this.lost);
    this.lost = setTimeout(() => {
      const { parked, element } = this;
      if (this.arrived || parked === undefined || element.error || tries > 2) return;
      this.target = (parked + MIDDLE) / this.fps;
      this.seeking = false;
      // Still waiting for the file is not a lost seek. Reopening it would only start that over.
      if (tries > 0 && element.readyState >= 1) element.load();
      else this.seekNow();
      this.guard(tries + 1);
    }, LOST_MS);
  }

  private seekNow(): void {
    if (this.target === undefined || this.element.readyState < 1) return;
    const { target } = this;
    this.target = undefined;
    this.seeking = true;
    if (!this.playing) this.expect(target);
    this.element.currentTime = target;
  }

  private landed(): void {
    this.seeking = false;
    if (this.target !== undefined) {
      this.seekNow();
    } else if (this.playing || this.arrived) {
      // Chrome can show the frame before it says the seek is over. Say so again now
      // that the element will admit to being ready.
      this.picture();
    } else {
      this.fallback = setTimeout(() => this.picture(), CALLBACK_MS);
    }
  }

  /**
   * `seeked` means decoded. The frame callback means it is really on the glass. The
   * first callback after a load can report an old frame, so wait for the right one.
   */
  private expect(seconds: number): void {
    this.stopWatching();
    const { element } = this;
    if (!element.requestVideoFrameCallback) return;
    const check = (_now: number, { mediaTime }: VideoFrameCallbackMetadata): void => {
      if (Math.abs(mediaTime - seconds) > 1.5 / this.fps) {
        this.watch = element.requestVideoFrameCallback(check);
        return;
      }
      this.watch = 0;
      this.presented = Math.floor(mediaTime * this.fps + 0.01);
      this.picture();
    };
    this.watch = element.requestVideoFrameCallback(check);
  }

  private picture(): void {
    clearTimeout(this.fallback);
    if (this.target !== undefined) return;
    clearTimeout(this.lost);
    this.arrived = true;
    this.onPicture?.();
  }

  private watchFrames(): void {
    this.stopWatching();
    const { element } = this;
    if (!element.requestVideoFrameCallback) return;
    const step = (_now: number, { mediaTime }: VideoFrameCallbackMetadata): void => {
      this.presented = Math.floor(mediaTime * this.fps + 0.01);
      this.watch = element.requestVideoFrameCallback(step);
    };
    this.watch = element.requestVideoFrameCallback(step);
  }

  private stopWatching(): void {
    clearTimeout(this.fallback);
    if (this.watch) this.element.cancelVideoFrameCallback?.(this.watch);
    this.watch = 0;
  }
}
