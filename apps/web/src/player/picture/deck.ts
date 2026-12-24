import "./deck.css";
import { type CardPicture, type Film, focusAt, type StillPicture } from "../../film";
import type { ResolveUrl } from "../audio/plan";
import type { Pass } from "../transport";
import { cardLookOf, loadFonts } from "../cards/look";
import { measureLogo } from "../cards/logo";
import { CardLayer } from "./card-layer";
import { Signs } from "./signs";
import { mediaPosition, runAt, type Run, runsOf, type Show, showsFrom } from "./shows";
import { StillLayer } from "./still-layer";
import { VideoSlot } from "./video-slot";

export type DeckOptions = {
  /** Video elements to keep. More means smoother fast cuts, and more memory. */
  slots?: number;
  /** Pictures to prepare after the current one. */
  ahead?: number;
};

type Layer = VideoSlot | StillLayer | CardLayer;
type Moment = {
  /** Clock time that is reaching the eye now. */
  time: number;
  position: number;
  /** Empty when paused. */
  passes: readonly Pass[];
};

/** Keeps this many stills and cards made. They are cheap. */
const LAYERS = 8;
/** A few display frames, which is as long as a new picture can take to be drawn. */
const LEAVE_MS = 60;
const OPEN_EVERY_MS = 60;
/** Beyond this the element cannot keep up, so show single frames instead. */
const FASTEST_VIDEO = 4;

/** Shows the picture of a film at a moment, with the next pictures already waiting behind it. */
export class PictureDeck {
  readonly root: HTMLDivElement;
  /** Runs when the right picture for the latest position is on screen. */
  onPicture: ((frame: number) => void) | undefined;

  /** How many updates found the right picture not ready yet. */
  late = 0;

  private film: Film | undefined;
  private runs: Run[] = [];
  private readonly slots: VideoSlot[] = [];
  private readonly layers = new Map<string, StillLayer | CardLayer>();
  private front: Layer | undefined;
  private moment: Moment = { time: 0, position: 0, passes: [] };
  /** Which show each slot is working on. */
  private readonly duty = new Map<VideoSlot, string>();
  /** How long this browser takes to get a parked video moving, learned as we go. */
  private startup = 0.045;
  private learning: VideoSlot | undefined;
  private announced = -1;
  private readonly signs: Signs;
  private readonly slotLimit: number;
  private readonly ahead: number;

  constructor(
    host: HTMLElement,
    private readonly resolve: ResolveUrl,
    { slots = 5, ahead = 3 }: DeckOptions = {},
  ) {
    this.slotLimit = slots;
    this.ahead = ahead;
    this.root = host.ownerDocument.createElement("div");
    this.root.className = "alm-deck";
    host.append(this.root);
    this.signs = new Signs(this.root);
  }

  setFilm(film: Film): void {
    this.film = film;
    this.runs = runsOf(film);
    this.announced = -1;
    // A still or card keeps its element only while its picture is the same.
    const wanted = new Set(this.runs.map(layerKey));
    const look = JSON.stringify(cardLookOf(film));
    const isDressed = look !== this.look;
    this.look = look;
    for (const [key, layer] of this.layers) {
      if (!wanted.has(key) && layer !== this.front) this.dropLayer(key, layer);
    }
    if (isDressed) this.redrawWords();
    if (film.look) {
      void loadFonts(film, (id) => this.urlOf(film, id)).then((isNew) => {
        // Words that were measured in another face are measured again in their own.
        if (!isNew || this.film !== film || this.fonts === look) return;
        this.fonts = look;
        this.redrawWords();
      });
    }
  }

  private readonly measured = new Set<string>();
  private look: string | undefined;
  private fonts: string | undefined;

  private redrawWords(): void {
    this.signs.redraw();
    for (const [key, layer] of this.layers) if (layer instanceof CardLayer) this.dropLayer(key, layer);
    if (this.front instanceof CardLayer) this.front = undefined;
    this.update(this.moment);
  }

  /** Head start a parked video needs, in seconds. */
  get headStart(): number {
    return this.front instanceof VideoSlot ? this.startup : 0;
  }

  /** The element on top, for tests and thumbnails. */
  get visible(): HTMLElement | undefined {
    return this.front?.element;
  }

  /** The file frame on screen and where it should be, when the picture is a playing video. */
  get drift(): number | undefined {
    const { front, moment } = this;
    const run = runAt(this.runs, moment.position);
    if (!(front instanceof VideoSlot) || !run || run.picture.type !== "video") return undefined;
    return front.mediaFrame - mediaPosition(run, moment.position);
  }

  /**
   * The position whose frame the viewer is looking at. Pausing there means the
   * picture does not twitch when it stops.
   */
  get seenPosition(): number | undefined {
    const { front, moment } = this;
    const run = runAt(this.runs, moment.position);
    if (!(front instanceof VideoSlot) || !run || run.picture.type !== "video") return undefined;
    const frame = front.presentedFrame;
    if (frame === undefined || run.picture.hold) return undefined;
    const position = run.at + frame - run.picture.in;
    return position >= run.at && position < run.at + run.frames ? position : undefined;
  }

  update(moment: Moment): void {
    this.moment = moment;
    if (!this.film) return;
    this.signs.render(this.film, moment.position);
    const pass = moment.passes[0];
    const run = runAt(this.runs, moment.position);
    if (!run) {
      this.clear();
      return;
    }
    if (pass && pass.rate > 0 && pass.rate <= FASTEST_VIDEO) this.roll(moment, pass);
    else this.still(run, moment.position);
  }

  dispose(): void {
    clearTimeout(this.later);
    for (const slot of this.slots) slot.dispose();
    for (const layer of this.layers.values()) layer.dispose();
    this.slots.length = 0;
    this.layers.clear();
    this.duty.clear();
    this.front = undefined;
    this.root.remove();
  }

  /** Nothing left to show, such as when the last scene is deleted. */
  private clear(): void {
    if (this.front) delete this.front.element.dataset.front;
    this.front = undefined;
    for (const slot of this.slots) slot.pause();
    for (const [key, layer] of this.layers) this.dropLayer(key, layer);
  }

  /** Parked on one frame, or shuttling too fast or backwards. */
  private still(run: Run, position: number): void {
    const current: Show = { run, pass: 0, time: 0, from: position };
    const layer = this.layerFor(current, true);
    if (layer instanceof VideoSlot) layer.park(mediaPosition(run, position));
    else if (layer) draw(layer, run, Math.floor(position));
    this.reveal(layer);
    this.rest(layer);
    // Neighbours wait until this picture has arrived, so scrubbing gets every seek.
    if (layer?.ready) this.prepare(this.after(run, current), layer);
  }

  private roll(moment: Moment, pass: Pass): void {
    const { time, position } = moment;
    const shows = showsFrom(this.runs, moment.passes, position, this.ahead + 1);
    const [current, ...next] = shows;
    if (!current) return;
    const layer = this.layerFor(current, true);
    if (layer instanceof VideoSlot) {
      const target = mediaPosition(current.run, position);
      if (isHold(current.run)) {
        layer.park(target);
      } else {
        const wasStill = !layer.isPlaying;
        layer.play(pass.rate);
        const error = layer.follow(target, pass.rate);
        if (wasStill) this.learning = undefined;
        this.learn(layer, error);
      }
    } else if (layer) {
      draw(layer, current.run, position);
    }
    this.reveal(layer);
    this.rest(layer, next[0]);
    this.prepare(next, layer);
    this.startNext(next[0], time, pass.rate, layer);
  }

  /** Sets the next video moving just early enough to be in step when it is shown. */
  private startNext(show: Show | undefined, time: number, rate: number, front?: Layer): void {
    if (!show || isHold(show.run) || show.run.picture.type !== "video") return;
    if (show.time - time > this.startup) return;
    const slot = this.slots.find((one) => this.duty.get(one) === dutyKey(show));
    if (!slot || slot === front || slot.isPlaying || !slot.ready) return;
    slot.play(rate);
    this.learning = slot;
  }

  /** Nudges the head start by how far out the last cut landed. */
  private learn(slot: VideoSlot, error: number): void {
    if (this.learning !== slot || !this.film) return;
    this.learning = undefined;
    const late = -error / this.film.fps;
    if (Math.abs(late) < 0.2) this.startup = clamp(this.startup + late * 0.4, 0, 0.15);
  }

  /** Never goes black: the old picture stays until the new one is really there. */
  private reveal(layer: Layer | undefined): void {
    const { front } = this;
    if (!layer) return;
    const failed = layer instanceof VideoSlot && layer.failed;
    if (layer !== front && (layer.ready || failed || !front)) {
      layer.element.dataset.front = "";
      delete layer.element.dataset.leaving;
      if (front) this.leave(front.element);
      this.front = layer;
    }
    if (layer === this.front && layer.ready) this.announce();
  }

  private leave(element: HTMLElement): void {
    delete element.dataset.front;
    element.dataset.leaving = "";
    this.leaving.push(element);
    setTimeout(() => {
      delete this.leaving.shift()?.dataset.leaving;
    }, LEAVE_MS);
  }

  private readonly leaving: HTMLElement[] = [];

  /** Stops any video that is neither on screen nor about to be. */
  private rest(current: Layer | undefined, next?: Show): void {
    if (current !== this.front) this.late++;
    for (const slot of this.slots) {
      if (slot === current || !slot.isPlaying) continue;
      if (!next || this.duty.get(slot) !== dutyKey(next)) slot.pause();
    }
  }

  private announce(): void {
    const frame = Math.floor(this.moment.position);
    if (frame === this.announced) return;
    this.announced = frame;
    this.onPicture?.(frame);
  }

  private prepare(shows: readonly Show[], current: Layer | undefined): void {
    for (const show of shows) {
      const layer = this.layerFor(show, false);
      if (!layer || layer === current) continue;
      if (layer instanceof VideoSlot) {
        if (!layer.isPlaying) layer.park(mediaPosition(show.run, show.from));
      } else {
        draw(layer, show.run, show.from);
      }
    }
  }

  private after(run: Run, current: Show): Show[] {
    const index = this.runs.indexOf(run);
    return this.runs
      .slice(index + 1, index + 1 + this.ahead)
      .map((next) => ({ ...current, run: next, from: next.at }));
  }

  private layerFor(show: Show, onScreen: boolean): Layer | undefined {
    const { film } = this;
    const { picture } = show.run;
    if (!film) return undefined;
    if (picture.type === "video") return this.slotFor(show, onScreen);
    const key = layerKey(show.run);
    let layer = this.layers.get(key);
    if (layer) {
      // Most recently used goes last.
      this.layers.delete(key);
    } else {
      layer =
        picture.type === "still" ? this.makeStill(film, picture) : this.makeCard(film, picture);
      if (!layer) return undefined;
      this.root.append(layer.element);
    }
    this.layers.set(key, layer);
    this.trimLayers();
    return layer;
  }

  private makeStill(film: Film, picture: StillPicture): StillLayer | undefined {
    const url = this.urlOf(film, picture.assetId);
    return url === undefined
      ? undefined
      : new StillLayer(document, url, () => this.update(this.moment));
  }

  private makeCard(film: Film, picture: CardPicture): CardLayer {
    const background = picture.background && this.urlOf(film, picture.background);
    const logo = picture.logo && this.urlOf(film, picture.logo);
    if (logo && !this.measured.has(logo)) {
      this.measured.add(logo);
      void measureLogo(logo).then(() => this.redrawWords());
    }
    return new CardLayer(document, picture, { ...(background && { background }), ...(logo && { logo }) }, film.fps, cardLookOf(film));
  }

  private trimLayers(): void {
    for (const [key, layer] of this.layers) {
      if (this.layers.size <= LAYERS) return;
      if (layer !== this.front) this.dropLayer(key, layer);
    }
  }

  private dropLayer(key: string, layer: StillLayer | CardLayer): void {
    layer.dispose();
    this.layers.delete(key);
  }

  /** Finds the best element for a run: one already on it, then one with the file open. */
  private slotFor(show: Show, onScreen: boolean): VideoSlot | undefined {
    const { film } = this;
    const { picture } = show.run;
    if (!film || picture.type !== "video") return undefined;
    const { assetId, fit } = picture;
    const url = this.urlOf(film, assetId);
    if (url === undefined) return undefined;
    const key = dutyKey(show);
    const target = Math.floor(mediaPosition(show.run, show.from));
    const free = (slot: VideoSlot): boolean => onScreen || !this.busy(slot);
    const same = this.slots.filter((slot) => slot.url === url);
    const slot =
      this.slots.find((one) => this.duty.get(one) === key && one.url === url) ??
      (onScreen ? this.continues(same, target) : undefined) ??
      same.find((one) => free(one) && one !== this.front && one.parked === target) ??
      same.find((one) => free(one) && one !== this.front) ??
      this.spare(onScreen);
    if (!slot || (slot.url !== url && !this.mayOpen())) return undefined;
    this.duty.set(slot, key);
    slot.element.style.setProperty("--fit", fit);
    slot.element.style.setProperty("--focus", focusAt(picture.focus));
    slot.load(assetId, url, film.fps, this.posterOf(film, assetId));
    return slot;
  }

  /**
   * Opening a file is the one slow thing here. A scrub across many clips would open one for
   * each, so they are spaced out, and the last one asked for is always opened.
   */
  private mayOpen(): boolean {
    const wait = this.opened + OPEN_EVERY_MS - performance.now();
    if (wait > 0 && this.moment.passes.length === 0) {
      this.later ??= setTimeout(() => {
        this.later = undefined;
        this.update(this.moment);
      }, wait);
      return false;
    }
    this.opened = performance.now();
    return true;
  }

  private opened = Number.NEGATIVE_INFINITY;
  private later: ReturnType<typeof setTimeout> | undefined;

  /** After an edit or a seek inside one file, keep the element that is already showing. */
  private continues(same: readonly VideoSlot[], target: number): VideoSlot | undefined {
    const { front } = this;
    if (!(front instanceof VideoSlot) || !same.includes(front)) return undefined;
    const near = Math.abs(front.mediaFrame - target) < (this.film?.fps ?? 24) / 2;
    return near || !this.moment.passes.length ? front : undefined;
  }

  /** A slot is busy while it is on screen or getting ready for something still coming up. */
  private busy(slot: VideoSlot): boolean {
    if (slot === this.front) return true;
    const duty = this.duty.get(slot);
    return duty !== undefined && this.upcoming().has(duty);
  }

  private upcoming(): Set<string> {
    const { passes, position } = this.moment;
    const run = runAt(this.runs, position);
    if (!run) return new Set();
    const shows = passes.length
      ? showsFrom(this.runs, passes, position, this.ahead + 1)
      : [
          { run, pass: 0, time: 0, from: position },
          ...this.after(run, { run, pass: 0, time: 0, from: 0 }),
        ];
    return new Set(shows.map(dutyKey));
  }

  private spare(onScreen: boolean): VideoSlot | undefined {
    if (this.slots.length < this.slotLimit) {
      const slot = new VideoSlot(document);
      slot.onPicture = () => this.update(this.moment);
      this.slots.push(slot);
      this.root.append(slot.element);
      return slot;
    }
    const others = this.slots.filter((slot) => slot !== this.front);
    const resting = others.filter((slot) => slot.element.dataset.leaving === undefined);
    const free = resting.find((slot) => !this.busy(slot));
    // What is on screen always gets one, even one that has only just left it. Otherwise a fast
    // run of jumps finds them all taken, and the last picture never comes.
    return free ?? (onScreen ? (resting.at(-1) ?? others[0]) : undefined);
  }

  private urlOf(film: Film, assetId: string): string | undefined {
    const media = film.media[assetId];
    return media && this.resolve(media, assetId, "picture");
  }

  private posterOf(film: Film, assetId: string): string | undefined {
    const media = film.media[assetId];
    return media?.poster ? this.resolve(media, assetId, "poster") : undefined;
  }
}

function draw(layer: StillLayer | CardLayer, run: Run, position: number): void {
  const elapsed = position - run.at;
  if (layer instanceof CardLayer) layer.render(elapsed);
  else if (run.picture.type === "still") layer.render(run.picture, elapsed);
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function isHold({ picture }: Run): boolean {
  return picture.type === "video" && picture.hold === true;
}

/** The lap matters: a loop needs its first shot ready while its last one plays. */
function dutyKey({ run, pass }: Show): string {
  return `${pass}/${run.id}`;
}

/** A still or card is known by what it shows, so an edit elsewhere never makes it again. */
function layerKey({ picture }: Run): string {
  return JSON.stringify(picture.type === "still" ? { still: picture.assetId } : picture);
}
