import type { BeatSpan, Film, SceneSpan, Segment, SoundClip, Span } from "../../film";
import type { Peaks } from "../../media/loudness";
import type { Thumb } from "./thumbs";
import type { StripView } from "./view";

/** Heights from the top: scene names, pictures, then sound and pauses. */
export type Bands = { names: number; pictures: number; seam: number; sound: number };
export const bandsFor = (coarse: boolean, phone = false): Bands => ({
  names: 22,
  // On a phone the room below needs the height more.
  pictures: phone ? 48 : 56,
  seam: 5,
  sound: phone ? 26 : coarse ? 44 : 32,
});
export const heightOf = (bands: Bands): number =>
  bands.names + bands.pictures + bands.seam + bands.sound;

export type Palette = {
  ink: string;
  dim: string;
  faint: string;
  accent: string;
  accentSoft: string;
  warn: string;
  warnSoft: string;
  raised: string;
  card: string;
  cardInk: string;
  canvas: string;
  sans: string;
};

export function readPalette(element: Element): Palette {
  const style = getComputedStyle(element);
  const read = (name: string, fallback: string): string =>
    style.getPropertyValue(name).trim() || fallback;
  return {
    ink: read("--alm-text-primary", "#eef6fa"),
    dim: read("--alm-text-secondary", "#8fb0c4"),
    faint: read("--alm-text-muted", "#5d7a8c"),
    accent: read("--alm-accent-primary", "#2ec4ea"),
    accentSoft: read("--alm-accent-primary-soft", "rgba(46, 196, 234, 0.13)"),
    warn: read("--alm-accent-attention", "#ff8f2a"),
    warnSoft: read("--alm-accent-attention-soft", "rgba(255, 143, 42, 0.15)"),
    raised: read("--alm-bg-hover", "rgba(255, 255, 255, 0.06)"),
    canvas: read("--alm-bg-canvas", "#07111c"),
    card: read("--alm-stage-raised", "#141414"),
    cardInk: read("--alm-stage-ink", "#f5f5f5"),
    sans: read("--alm-font-sans", "system-ui, sans-serif"),
  };
}

export type Scenery = {
  context: CanvasRenderingContext2D;
  view: StripView;
  film: Film;
  bands: Bands;
  palette: Palette;
  range: Span | undefined;
  /** The pause or the overrun under the pointer, or being dragged. */
  grip: { kind: "gap" | "length"; beat: BeatSpan; active: boolean; locked: boolean } | undefined;
  /** The scene under the playhead. Its name is brighter. */
  sceneId: string | undefined;
  marked: ReadonlySet<string>;
  thumb: (segment: Segment, offset: number) => Thumb | undefined;
  peaks: (assetId: string) => Peaks | undefined;
  /** Pixels a segment is away from its place while it moves there. */
  offsetOf: (segmentId: string) => number;
};

/** Draws everything but the playhead. Only what is on screen costs anything. */
export function paint(scenery: Scenery): void {
  const { context, view, bands } = scenery;
  context.clearRect(0, 0, view.width, heightOf(bands));
  paintNames(scenery);
  paintPictures(scenery);
  paintBeats(scenery);
  paintSound(scenery);
  paintOverruns(scenery);
  paintGrip(scenery);
  paintRange(scenery);
}

/** Spans that touch the view, found by halving rather than by looking at each one. */
export function visible<T extends Span>(view: StripView, spans: readonly T[]): T[] {
  const left = view.toFrame(0);
  const right = view.toFrame(view.width);
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const span = spans[middle] as T;
    if (span.at + span.frames <= left) low = middle + 1;
    else high = middle;
  }
  const found: T[] = [];
  for (let index = low; index < spans.length; index++) {
    const span = spans[index] as T;
    if (span.at >= right) break;
    found.push(span);
  }
  return found;
}

function paintNames(scenery: Scenery): void {
  const { context, view, film, bands, palette, sceneId, marked } = scenery;
  context.textBaseline = "middle";
  context.fillStyle = palette.accent;
  for (const scene of marked.size ? visible(view, film.scenes) : []) {
    if (!marked.has(scene.id)) continue;
    const left = view.toX(scene.at);
    const width = Math.max(1, scene.frames * view.scale - SCENE_SPACE);
    context.fillRect(left, bands.names - 4, width, 2);
  }
  let free = Number.NEGATIVE_INFINITY;
  const y = bands.names / 2 - 1;
  for (const scene of visible(view, film.scenes)) {
    const left = view.toX(scene.at);
    const right = view.toX(scene.at + scene.frames);
    // The name slides along the edge while its scene is still in view.
    const x = Math.max(2, left + 2);
    const number = String(scene.number);
    context.font = `600 11px ${palette.sans}`;
    const wide = context.measureText(number).width;
    const current = scene.id === sceneId;
    const quiet = marked.has(scene.id) ? palette.accent : palette.faint;
    if (x < free || (x + wide > right + 4 && !current)) continue;
    context.fillStyle = current ? palette.ink : quiet;
    context.fillText(number, x, y);
    free = x + wide + 9;
    const room = right - x - wide - 14;
    if (room < 34 || !scene.title) continue;
    context.font = `480 11px ${palette.sans}`;
    context.fillStyle = current ? palette.dim : quiet;
    context.fillText(fitText(context, scene.title, room), x + wide + 6, y);
  }
}

const SCENE_SPACE = 2;
const RADIUS = 4;

function paintPictures(scenery: Scenery): void {
  const { context, view, film, bands } = scenery;
  const top = bands.names;
  const scenes = new Map(film.scenes.map((scene) => [scene.at, scene]));
  const ends = new Set(film.scenes.map((scene) => scene.at + scene.frames));
  for (const segment of visible(view, film.segments)) {
    const starts = scenes.has(segment.at);
    const finishes = ends.has(segment.at + segment.frames);
    const away = scenery.offsetOf(segment.id);
    const left = view.toX(segment.at) + away;
    const space = starts ? 0 : 0.5;
    const right = view.toX(segment.at + segment.frames) + away - (finishes ? SCENE_SPACE : 0.5);
    const width = Math.max(0.75, right - left - space);
    context.save();
    context.beginPath();
    const round = width > RADIUS * 2.5 ? RADIUS : Math.min(1, width / 3);
    const a = starts ? round : 0;
    const b = finishes ? round : 0;
    context.roundRect(left + space, top, width, bands.pictures, [a, b, b, a]);
    context.clip();
    paintSegment(scenery, segment, left, right, top);
    context.restore();
  }
}

function paintSegment(
  { context, view, film, bands, palette, thumb }: Scenery,
  segment: Segment,
  left: number,
  right: number,
  top: number,
): void {
  const { picture } = segment;
  context.fillStyle = picture.type === "card" ? palette.card : "#000";
  context.fillRect(left, top, right - left, bands.pictures);
  if (picture.type === "card") {
    const words = picture.text.line ?? picture.text.title ?? picture.text.action ?? "";
    paintWords(context, words, Math.max(left, 0), right, top, bands.pictures, palette);
    return;
  }
  const tile = (bands.pictures * film.width) / film.height;
  const first = Math.max(0, Math.floor(-left / tile));
  const last = Math.min(Math.ceil((right - left) / tile), Math.ceil((view.width - left) / tile));
  for (let index = first; index < last; index++) {
    const x = left + index * tile;
    const image = thumb(segment, Math.min(segment.frames - 1, (index * tile) / view.scale));
    if (!image) continue;
    drawCover(context, image, x, top, Math.min(tile, right - left), tile, bands.pictures);
  }
}

/** Fills a tile. A sliver of a scene shows the middle of its picture, not the left edge. */
function drawCover(
  context: CanvasRenderingContext2D,
  image: Thumb,
  x: number,
  y: number,
  shown: number,
  width: number,
  height: number,
): void {
  const scale = Math.max(width / image.width, height / image.height);
  const w = shown / scale;
  const h = height / scale;
  context.drawImage(image, (image.width - w) / 2, (image.height - h) / 2, w, h, x, y, shown, height);
}

const WORD_SIZE = 10.5;
const WORD_LEADING = 13;

function paintWords(
  context: CanvasRenderingContext2D,
  words: string,
  left: number,
  right: number,
  top: number,
  height: number,
  { cardInk, sans }: Palette,
): void {
  const room = right - left - 14;
  if (room < 26) {
    paintScribble(context, left, right, top + height / 2, cardInk);
    return;
  }
  context.font = `480 ${WORD_SIZE}px ${sans}`;
  context.fillStyle = cardInk;
  context.globalAlpha = 0.72;
  const lines = wrap(context, words, Math.min(room, 190), 3);
  const start = top + height / 2 - ((lines.length - 1) * WORD_LEADING) / 2;
  lines.forEach((line, index) => context.fillText(line, left + 7, start + index * WORD_LEADING));
  context.globalAlpha = 1;
}

/** Too narrow for words, so just enough to say there are some. */
function paintScribble(
  context: CanvasRenderingContext2D,
  left: number,
  right: number,
  middle: number,
  ink: string,
): void {
  const width = Math.min(12, right - left - 4);
  if (width < 2) return;
  const x = left + (right - left - width) / 2;
  context.fillStyle = ink;
  context.globalAlpha = 0.24;
  for (const [y, part] of [[-5, 1], [-1, 0.8], [3, 0.55]] as const) {
    context.fillRect(x, middle + y, width * part, 1.5);
  }
  context.globalAlpha = 1;
}

const wrapped = new Map<string, string[]>();

/** Breaks text into lines. Remembered, because measuring text is the slow part of a repaint. */
function wrap(context: CanvasRenderingContext2D, text: string, room: number, most: number): string[] {
  const width = Math.floor(room / 8) * 8;
  const key = `${width}|${text}`;
  const known = wrapped.get(key);
  if (known) return known;
  const lines: string[] = [];
  let line = "";
  const words = text.split(/\s+/u);
  for (const [index, word] of words.entries()) {
    const longer = line ? `${line} ${word}` : word;
    if (!line || context.measureText(longer).width <= width) {
      line = longer;
      continue;
    }
    if (lines.length === most - 1) {
      line = fitText(context, [line, ...words.slice(index)].join(" "), width);
      break;
    }
    lines.push(line);
    line = word;
  }
  lines.push(fitText(context, line, width));
  if (wrapped.size > 2000) wrapped.clear();
  wrapped.set(key, lines);
  return lines;
}

function fitText(context: CanvasRenderingContext2D, text: string, room: number): string {
  if (context.measureText(text).width <= room) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (context.measureText(`${text.slice(0, middle).trimEnd()}…`).width <= room) low = middle;
    else high = middle - 1;
  }
  return low ? `${text.slice(0, low).trimEnd()}…` : "";
}

/** Each line is a bar. The spaces between the bars are the pauses. */
function paintBeats({ context, view, film, bands, palette }: Scenery): void {
  const top = bands.names + bands.pictures + bands.seam;
  context.fillStyle = palette.raised;
  context.beginPath();
  for (const beat of visible(view, film.beats)) {
    const left = view.toX(beat.at);
    const width = Math.max(0.75, view.toX(beat.at + beat.frames) - left - 1);
    context.roundRect(left, top, width, bands.sound, Math.min(3, width / 2));
  }
  context.fill();
}

function paintSound({ context, view, film, bands, palette, peaks }: Scenery): void {
  const middle = bands.names + bands.pictures + bands.seam + bands.sound / 2;
  const reach = bands.sound / 2 - 3;
  context.fillStyle = palette.accent;
  context.globalAlpha = 0.85;
  context.beginPath();
  for (const sound of film.sounds) {
    const left = Math.max(0, view.toX(sound.at));
    const right = Math.min(view.width, view.toX(sound.at + sound.frames));
    if (right <= 0 || left >= view.width) continue;
    const wave = peaks(sound.assetId);
    if (wave) addWave(context, wave, sound, view, film.fps, left, right, middle, reach);
  }
  context.fill();
  context.globalAlpha = 1;
}

const BAR = 2;
const BAR_STEP = 3;

function addWave(
  context: CanvasRenderingContext2D,
  { perSecond, values }: Peaks,
  sound: SoundClip,
  view: StripView,
  fps: number,
  left: number,
  right: number,
  middle: number,
  reach: number,
): void {
  const perFrame = perSecond / fps;
  // Bars sit on a grid fixed to the film, so they do not shimmer while it scrolls.
  const origin = view.toX(sound.at);
  const first = Math.max(0, Math.floor((left - origin) / BAR_STEP));
  for (let index = first; ; index++) {
    const x = origin + index * BAR_STEP;
    if (!(x < right)) break;
    const from = (sound.in + (index * BAR_STEP) / view.scale) * perFrame;
    const to = from + (BAR_STEP / view.scale) * perFrame;
    let peak = 0;
    for (let at = Math.floor(from); at < Math.max(to, from + 1); at++) {
      peak = Math.max(peak, values[at] ?? 0);
    }
    // Quiet speech should still be visible.
    const size = Math.max(0.5, Math.sqrt(peak / 255) * reach);
    context.rect(x, middle - size, Math.min(BAR, right - x), size * 2);
  }
}

/** A voice that does not fit its line spills out of it in stripes, over whatever comes next. */
function paintOverruns({ context, view, film, bands, palette }: Scenery): void {
  const top = bands.names + bands.pictures + bands.seam;
  for (const { at, frames, overrun = 0 } of film.beats) {
    if (overrun <= 0) continue;
    const left = view.toX(at + frames);
    // Its own scale, so it keeps its size while the lines after it are being pushed away.
    const width = Math.max(3, overrun * view.scale);
    if (left > view.width || left + width < 0) continue;
    context.save();
    context.beginPath();
    context.rect(left, top, width, bands.sound);
    context.clip();
    context.fillStyle = palette.warnSoft;
    context.fillRect(left, top, width, bands.sound);
    context.strokeStyle = palette.warn;
    context.lineWidth = 1.5;
    context.globalAlpha = 0.75;
    context.beginPath();
    for (let x = left - bands.sound; x < left + width; x += 6) {
      context.moveTo(x, top + bands.sound);
      context.lineTo(x + bands.sound, top);
    }
    context.stroke();
    context.restore();
    context.fillStyle = palette.warn;
    context.fillRect(left - 1, top, 2, bands.sound);
  }
}

/** What is under the pointer lights up, with a handle at the edge that moves. */
function paintGrip({ context, view, bands, palette, grip }: Scenery): void {
  if (!grip) return;
  const { beat, kind, active, locked } = grip;
  const top = bands.names + bands.pictures + bands.seam;
  const isGap = kind === "gap";
  const right = view.toX(isGap ? beat.at : beat.at + beat.frames);
  const ink = locked ? palette.faint : isGap ? palette.accent : palette.warn;
  if (isGap) {
    const left = view.toX(beat.at - beat.gap - 0.001);
    context.fillStyle = locked ? palette.raised : palette.accentSoft;
    if (right - left > 1) context.fillRect(left, top, right - left - 1, bands.sound);
  }
  context.fillStyle = ink;
  context.beginPath();
  const width = active ? 5 : 3;
  const grow = active ? 2 : 0;
  context.roundRect(right - width / 2 - 0.5, top - grow, width, bands.sound + grow * 2, width / 2);
  context.fill();
}

function paintRange({ context, view, bands, palette, range }: Scenery): void {
  if (!range) return;
  const left = view.toX(range.at);
  const right = view.toX(range.at + range.frames);
  const height = heightOf(bands);
  context.fillStyle = palette.canvas;
  context.globalAlpha = 0.66;
  context.fillRect(0, bands.names, Math.max(0, left), height);
  context.fillRect(right, bands.names, Math.max(0, view.width - right), height);
  context.globalAlpha = 1;
  context.fillStyle = palette.ink;
  for (const [x, turn] of [[left, 1], [right, -1]] as const) {
    context.fillRect(x - 1, bands.names, 2, bands.pictures);
    context.fillRect(turn > 0 ? x : x - 6, bands.names, 6, 2);
    context.fillRect(turn > 0 ? x : x - 6, bands.names + bands.pictures - 2, 6, 2);
  }
}

export type { SceneSpan };
