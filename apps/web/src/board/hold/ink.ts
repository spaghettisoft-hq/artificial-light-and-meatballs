import { clamp, between, ease, mix, settle } from "./ease";
import { Scissors } from "./cutting";
import type { Vendor } from "../../protocol/settings";
import { markOf } from "./marks";
import type { Hold } from "./model";
import type { Row } from "./rows";
import type { Frame, Stroke, Table } from "./table";
import type { Piece, VersionRow } from "./version";
import type { Place } from "./wall";

/** What there is to draw. `shown` is how many letters of a take are there by now. */
export type Picture = {
  table: Table;
  seats: readonly { id: string; vendor: Vendor; state: Hold["seats"][number]["state"]; rows: readonly Row[]; shown: number }[];
  isStopped: boolean;
  editor: { vendor?: Vendor } | undefined;
  version: readonly VersionRow[];
  /** The scenes it is being cut into so far, once it is done. `shape` is how wide the film is for its height. */
  cut?: { pieces: readonly Piece[]; shape: number } | undefined;
};

/** Milliseconds from when the scenes are there. */
export const LANDING = { gathers: 250, gathered: 2_150, leaves: 2_500, lands: 4_000, shows: 3_950, ends: 4_650 };
/** The script stands already. Then nothing has to gather first, and all of it leaves almost at once. */
const AHEAD_MS = 1_900;
const INTRO_MS = 1_350;
const ARRIVES_MS = 900;
const FLIES_MS = 550;
/** Words come at their own pace. More than this nobody sees. */
const WRITING_MS = 45;

const deepOf = (version: readonly VersionRow[]): number => (version.at(-1)?.row ?? 0) + 1;

type Color = "text" | "soft" | "accent";

/**
 * Draws it all with hairlines on one canvas over the window. It draws only when there is something new, so a long
 * wait is as still as the page it is on.
 */
export class Ink {
  private readonly canvas: HTMLCanvasElement;
  private readonly pen: CanvasRenderingContext2D | null;
  private readonly isCalm: boolean;
  private picture: Picture | undefined;
  private colors: Record<Color, string> = { text: "", soft: "", accent: "" };
  private numbers = "";
  private readonly shapes = new Map<Vendor, { path: Path2D; length: number }>();
  /** When the first line began to be drawn, when the editor came in, and when the scenes were there. */
  private began = Number.NEGATIVE_INFINITY;
  private editorCame = Number.NEGATIVE_INFINITY;
  private landed: number | undefined;
  private readonly scissors: Scissors;
  /** Where the rows of the script and its frames stood when the scenes were there. */
  private stood = new Map<string, Stroke>();
  private framed: (Frame | undefined)[] = [];
  /** When each row of the one version came in. */
  private readonly came = new Map<string, number>();
  private places: readonly Place[] = [];
  private edge: { left: number; right: number; y: number } | undefined;
  private frame = 0;
  private last = 0;

  constructor(canvas: HTMLCanvasElement, { isNew, isCalm }: { isNew: boolean; isCalm: boolean }) {
    this.canvas = canvas;
    this.pen = canvas.getContext("2d");
    this.isCalm = isCalm;
    this.scissors = new Scissors(isCalm);
    if (isNew && !isCalm) this.began = performance.now();
  }

  /** The colors of the theme, and a sheet as large as the window. */
  fit(): void {
    const style = getComputedStyle(document.documentElement);
    const color = (name: string): string => style.getPropertyValue(name).trim();
    this.numbers = `500 10px ${color("--alm-font-mono")}`;
    this.colors = { text: color("--alm-text-primary"), soft: color("--alm-text-secondary"), accent: color("--alm-accent-primary") };
    const sharp = window.devicePixelRatio || 1;
    this.canvas.width = window.innerWidth * sharp;
    this.canvas.height = window.innerHeight * sharp;
    this.pen?.setTransform(sharp, 0, 0, sharp, 0, 0);
    this.wake();
  }

  show(picture: Picture): void {
    const before = this.picture;
    const now = performance.now();
    if (before && !before.editor && picture.editor && !this.isCalm) this.editorCame = now;
    // The rows that are on their way to the wall stay as they are.
    this.picture = this.landed === undefined || !before ? picture : { ...picture, version: before.version };
    if (this.landed === undefined) {
      this.receive(before ? now : Number.NEGATIVE_INFINITY, 40);
      // What the editor wrote last is still on its way to the column then, and that place moves along.
      if (picture.cut) this.scissors.show(now, { table: picture.table, rows: picture.version, ...picture.cut, isNew: before !== undefined });
    }
    this.wake();
  }

  /**
   * The scenes are there. The rows gather, come apart, and go where the words stand. The answer is how much of that is
   * over already, in milliseconds.
   */
  land(version: readonly VersionRow[]): number {
    if (!this.picture) return 0;
    const { version: before } = this.picture;
    const ahead = before.length > 0 ? AHEAD_MS : 0;
    const now = performance.now();
    this.stood = this.standing(before, version, now);
    this.landed = now - ahead;
    this.picture = { ...this.picture, version };
    const fresh = version.filter(({ key }) => !this.came.has(key) && !this.stood.has(key)).length;
    this.receive(ahead > 0 ? now : now + LANDING.gathers, Math.max(0, LANDING.gathered - LANDING.gathers - ahead - FLIES_MS) / Math.max(1, fresh));
    this.wake();
    return ahead;
  }

  /** Where everything is in the moment the scenes are there. A scene's title begins where its frame has one, or else at its first row. */
  private standing(before: readonly VersionRow[], version: readonly VersionRow[], now: number): Map<string, Stroke> {
    const stood = new Map<string, Stroke>();
    this.framed = [];
    if (before.length === 0) return stood;
    for (const { key, kind } of before) if (kind !== "title") stood.set(key, this.placeOf(key, before, now));
    const sheet = this.scissors.sheet(now);
    for (const { key, kind, group, length } of version) {
      if (kind !== "title") continue;
      const first = version.find((row) => row.group === group && stood.has(row.key));
      const at = first && this.scissors.sceneOf(first.key, now);
      const scene = sheet.find(({ index }) => index === at);
      // Two scenes on the wall never come out of the same frame.
      const isTaken = scene !== undefined && this.framed.includes(scene.frame);
      if (scene && !isTaken) this.framed[group] = scene.frame;
      const [x, y] = scene && !isTaken ? scene.title : ((first && stood.get(first.key)) ?? [0, 0]);
      if (first) stood.set(key, scene && !isTaken ? scene.title : [x, y - 5, length]);
    }
    return stood;
  }

  private placeOf(key: string, version: readonly VersionRow[], now: number): Stroke {
    if (this.scissors.isOn) return this.scissors.at(key, now);
    const row = version.find((one) => one.key === key);
    return row && this.picture ? this.picture.table.column(row.row, deepOf(version), row.length) : [0, 0, 0];
  }

  /** Called when the wall stands, right before the rows leave for it. */
  aim(places: readonly Place[], edge: { left: number; right: number; y: number }): void {
    this.places = places;
    this.edge = edge;
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.frame = -1;
  }

  /** What is new comes in one after the other, and what went back is forgotten. */
  private receive(from: number, every: number): void {
    const { version = [] } = this.picture ?? {};
    const keys = new Set(version.map(({ key }) => key));
    for (const key of this.came.keys()) if (!keys.has(key)) this.came.delete(key);
    let next = 0;
    for (const { key } of version) if (!this.came.has(key)) this.came.set(key, this.isCalm ? Number.NEGATIVE_INFINITY : from + every * next++);
  }

  private wake(): void {
    if (this.frame === 0) this.frame = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    if (this.frame === -1) return;
    this.frame = 0;
    const isMoving = this.isMoving(now);
    if (!isMoving && now - this.last < WRITING_MS) {
      this.wake();
      return;
    }
    this.last = now;
    this.draw(now);
    if (isMoving || (this.landed === undefined && !this.picture?.isStopped && this.scissors.isReading(now))) this.wake();
  };

  private isMoving(now: number): boolean {
    if (this.landed !== undefined) return now < this.landed + LANDING.ends;
    return now < this.began + INTRO_MS + 1_400 || now < this.editorCame + ARRIVES_MS + 600 || [...this.came.values()].some((at) => now < at + FLIES_MS) || this.scissors.isMoving(now);
  }

  private draw(now: number): void {
    const { pen, picture } = this;
    if (!pen || !picture) return;
    const { table, seats, editor } = picture;
    pen.clearRect(0, 0, window.innerWidth, window.innerHeight);
    pen.lineJoin = "round";
    const since = this.landed === undefined ? Number.NEGATIVE_INFINITY : now - this.landed;
    const born = settle(between(now, this.began, this.began + INTRO_MS));
    const comes = editor ? ease(between(now, this.editorCame, this.editorCame + ARRIVES_MS)) : 0;
    const apart = between(since, LANDING.leaves, LANDING.lands);
    const gone = between(since, LANDING.lands - 250, LANDING.lands + 50);
    const total = table.along.at(-1) ?? 0;
    const lastSeat = table.seats.at(-1)?.along ?? 0;
    // Until there is an editor, the line fades on its way back.
    const rim = lastSeat + (total - lastSeat) * 0.8;
    const end = mix(rim, total - table.markSize / 2 - (table.isPhone ? 5 : 11), comes);
    this.line(end * born, (at) => 0.62 * (1 - gone) * (at > lastSeat ? mix(1 - clamp((at - lastSeat) / (rim - lastSeat)) ** 1.4, 1, comes) : 1), apart);
    const leaving = 1 - clamp(apart * 3);
    for (const [index, { vendor, state }] of seats.entries()) {
      const seat = table.seats[index];
      const bright = { waiting: 0.38, reading: 0.62, writing: 0.8, done: 0.55, failed: 0.2 }[state];
      if (seat) this.mark(vendor, seat.at, clamp((born * end - seat.along + 60) / 150), (picture.isStopped && state !== "done" ? 0.38 : bright) * leaving);
    }
    if (editor) this.mark(editor.vendor, table.editor, between(now, this.editorCame + 750, this.editorCame + 1_250), 0.85 * leaving);
    // A light goes round once when they begin, and once more to the editor. Then never again.
    this.light(now, this.began + 1_200, 1_400, 0, rim);
    this.light(now, this.editorCame - 60, 1_150, lastSeat, total);
    this.pages(now, leaving);
    this.version(now, since, apart, gone);
  }

  private stroke([x, y, length]: Stroke, color: Color, alpha: number, thick = 1.05): void {
    const { pen } = this;
    if (!pen || length < 0.4 || alpha < 0.01) return;
    pen.globalAlpha = clamp(alpha);
    pen.strokeStyle = this.colors[color];
    pen.lineWidth = thick;
    pen.lineCap = "round";
    pen.beginPath();
    pen.moveTo(x, y);
    pen.lineTo(x + length, y);
    pen.stroke();
  }

  /** `flat` is how far it has become the edge that the wall stands on. It leaves room for the marks until then. */
  private line(until: number, bright: (at: number) => number, flat: number): void {
    const { pen, picture, edge } = this;
    if (!pen || !picture) return;
    const { line, along, seats, markSize, isPhone } = picture.table;
    const total = along.at(-1) ?? 1;
    const room = markSize / 2 + (isPhone ? 6 : 11);
    const part = edge ? ease(flat) : 0;
    pen.lineCap = "butt";
    pen.lineWidth = 1.15;
    // In runs of the same brightness, because a line of short strokes looks dotted.
    let run: { alpha: number; color: Color; spots: [number, number][] } | undefined;
    const finish = (): void => {
      if (!run || run.alpha === 0 || run.spots.length < 2) return;
      pen.globalAlpha = run.alpha;
      pen.strokeStyle = this.colors[run.color];
      pen.beginPath();
      for (const [index, [x, y]] of run.spots.entries()) if (index === 0) pen.moveTo(x, y); else pen.lineTo(x, y);
      pen.stroke();
    };
    for (const [index, [x, y]] of line.entries()) {
      const at = along[index] ?? 0;
      const isMark = seats.some((seat) => Math.abs(seat.along - at) < room);
      const alpha = at > until ? 0 : Math.round(bright(at) * (isMark ? flat : 1) * 24) / 24;
      const color = at / total < 0.1 && flat === 0 ? "accent" : "soft";
      const spot: [number, number] = edge ? [mix(x, mix(edge.left, edge.right, at / total), part), mix(y, edge.y, part)] : [x, y];
      if (run?.alpha === alpha && run.color === color) run.spots.push(spot);
      else {
        run?.spots.push(spot);
        finish();
        run = { alpha, color, spots: [spot] };
      }
    }
    finish();
  }

  /** Nobody's mark is a small ring. */
  private mark(vendor: Vendor | undefined, [x, y]: readonly [number, number], part: number, alpha: number): void {
    const { pen, picture } = this;
    if (!pen || !picture || part <= 0 || alpha <= 0) return;
    const size = picture.table.markSize;
    pen.save();
    pen.globalAlpha = alpha * (vendor === "openai" ? 0.72 : 1);
    pen.strokeStyle = this.colors.text;
    if (!vendor) {
      pen.lineWidth = 1.15;
      pen.beginPath();
      pen.arc(x, y, size * 0.2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * part);
      pen.stroke();
    } else {
      const { path, length } = this.shapeOf(vendor);
      const scale = size / 24;
      pen.translate(x - size / 2, y - size / 2);
      pen.scale(scale, scale);
      pen.lineWidth = (vendor === "openai" ? 0.95 : 1.15) / scale;
      if (part < 1) pen.setLineDash([length * part, length * 2]);
      pen.stroke(path);
    }
    pen.restore();
  }

  private shapeOf(vendor: Vendor): { path: Path2D; length: number } {
    const known = this.shapes.get(vendor);
    if (known) return known;
    const element = document.createElementNS("http://www.w3.org/2000/svg", "path");
    element.setAttribute("d", markOf(vendor));
    const shape = { path: new Path2D(markOf(vendor)), length: element.getTotalLength() };
    this.shapes.set(vendor, shape);
    return shape;
  }

  private light(now: number, from: number, lasts: number, start: number, end: number): void {
    const { pen, picture } = this;
    const part = (now - from) / lasts;
    if (!pen || !picture || !(part > 0 && part < 1)) return;
    const { line, along, isPhone } = picture.table;
    const [at, tail] = [mix(start, end, part), isPhone ? 60 : 130];
    pen.strokeStyle = this.colors.accent;
    pen.lineWidth = 1.5;
    for (let index = 1; index < line.length; index++) {
      const behind = at - (along[index] ?? 0);
      const [before, spot] = [line[index - 1], line[index]];
      if (behind < 0 || behind > tail || !before || !spot) continue;
      pen.globalAlpha = 0.9 * Math.sin(part * Math.PI) ** 0.5 * (1 - behind / tail) ** 2;
      pen.beginPath();
      pen.moveTo(before[0], before[1]);
      pen.lineTo(spot[0], spot[1]);
      pen.stroke();
    }
  }

  /** What they have written, row by row. A row that the one version has is fainter from then on. */
  private pages(now: number, leaving: number): void {
    const { pen, picture } = this;
    if (!pen || !picture) return;
    const { table, seats, version, isStopped } = picture;
    const taken = new Map<string, number>();
    for (const { key, from } of version) if (typeof from === "object") taken.set(`${from.seat}/${from.row.from}`, between(now, this.came.get(key) ?? now, (this.came.get(key) ?? now) + 300));
    for (const [seat, { id, state, rows, shown }] of seats.entries()) {
      const deep = (rows.at(-1)?.row ?? 0) + 1;
      for (const row of rows) {
        if (row.from >= shown) break;
        const isHead = state === "writing" && !isStopped && shown <= row.from + row.length;
        const stroke = table.place(seat, row.row, deep, Math.min(row.length, shown - row.from));
        if (isHead) {
          this.stroke(stroke, "accent", leaving, 1.5);
          pen.globalAlpha = leaving;
          pen.fillStyle = this.colors.accent;
          pen.beginPath();
          pen.arc(stroke[0] + stroke[2], stroke[1], table.isPhone ? 1.3 : 1.8, 0, Math.PI * 2);
          pen.fill();
        } else this.stroke(stroke, "soft", (row.isQuiet ? 0.3 : 0.58) * (1 - (taken.get(`${id}/${row.from}`) ?? 0) * 0.8) * leaving, 1);
      }
    }
  }

  private version(now: number, since: number, apart: number, gone: number): void {
    const { pen, picture } = this;
    if (!pen || !picture) return;
    const { version, table, seats } = picture;
    const deep = deepOf(version);
    const isCut = this.landed === undefined && this.scissors.isOn;
    const light = isCut && !picture.isStopped ? this.scissors.light(now) : undefined;
    for (const row of version) {
      const part = between(now, this.came.get(row.key) ?? now, (this.came.get(row.key) ?? now) + FLIES_MS);
      if (part === 0) continue;
      const home = isCut ? this.scissors.at(row.key, now) : (this.stood.get(row.key) ?? table.column(row.row, deep, row.length));
      const isTitle = row.kind === "title";
      const alpha = { title: 0.95, line: 0.62, quiet: 0.32 }[row.kind] * (isCut ? this.scissors.brightness(row.key, now) : 1);
      const thick = isTitle ? 1.6 : 1.05;
      if (apart > 0 && this.places.length > 0) this.settle(row, home, since, alpha * (1 - gone), thick);
      else if (part === 1) {
        const { bright, light: lit } = isCut ? this.scissors.inLight(row.key, now) : { bright: 1, light: 0 };
        this.stroke(home, isTitle ? "text" : "soft", alpha * bright, thick);
        if (lit > 0 && !picture.isStopped) this.stroke(home, "accent", 0.85 * lit, thick);
        // The light goes over the rows that are still in the column.
        if (light && this.scissors.sceneOf(row.key, now) === undefined) this.stroke(home, "accent", 0.85 * light.alpha * Math.exp(-(((home[1] - light.y) / 9) ** 2)), thick);
      }
      else this.fly(row, home, part, alpha, thick, seats.findIndex(({ id }) => typeof row.from === "object" && id === row.from.seat));
    }
    if (isCut) this.cuts(now);
    if (since >= 0) for (const [group, frame] of this.framed.entries()) if (frame) this.leave(frame, this.places[group]?.frame, since, group / Math.max(1, this.framed.length), gone);
    if (apart === 0) return;
    pen.lineWidth = 1;
    pen.strokeStyle = this.colors.soft;
    for (const [index, { frame }] of this.places.entries()) {
      if (this.framed[index]) continue;
      const open = settle(between(since, LANDING.leaves + 450 + index * 45, LANDING.lands));
      if (open === 0 || frame.top > window.innerHeight) continue;
      const half = (frame.width / 2) * open;
      pen.globalAlpha = 0.3 * open * (1 - gone);
      pen.strokeRect(frame.left + frame.width / 2 - half + 0.5, frame.top + 0.5, half * 2 - 1, frame.height - 1);
    }
  }

  /** The cuts, and the frames with the number and the title of each scene. */
  private cuts(now: number): void {
    const { pen, picture } = this;
    if (!pen || !picture) return;
    for (const { at: [x, y, wide], part, alpha } of this.scissors.lines(now)) this.stroke([x, y, wide * part], "accent", 0.9 * alpha, 1.2);
    for (const { index, frame, drawn, named, bright, title } of this.scissors.sheet(now)) {
      this.outline(frame, drawn, 0.5 * bright);
      if (picture.table.isPhone || named === 0) continue;
      pen.globalAlpha = 0.75 * named * bright;
      pen.fillStyle = this.colors.soft;
      pen.font = this.numbers;
      pen.textBaseline = "middle";
      pen.fillText(String(index + 1), frame.x, title[1] + 0.5);
      this.stroke([title[0], title[1], title[2] * settle(named)], "text", 0.85 * bright, 1.5);
    }
  }

  /** The edge of a frame, as far as it is drawn, from its corner around. */
  private outline({ x, y, wide, high }: Frame, part: number, alpha: number): void {
    const { pen } = this;
    if (!pen || part <= 0 || alpha <= 0) return;
    const round = 2 * (wide + high);
    pen.globalAlpha = alpha;
    pen.strokeStyle = this.colors.soft;
    pen.lineWidth = 1;
    if (part < 1) pen.setLineDash([round * part, round]);
    pen.strokeRect(Math.round(x) + 0.5, Math.round(y) + 0.5, Math.round(wide) - 1, Math.round(high) - 1);
    pen.setLineDash([]);
  }

  /** A frame of the sheet becomes the one on the wall. One whose card is a scroll away goes down and out. */
  private leave(from: Frame, to: DOMRect | undefined, since: number, late: number, gone: number): void {
    const start = LANDING.leaves + late * 350;
    const way = ease(between(since, start, LANDING.lands - 350 + late * 350));
    if (!to) return this.outline({ ...from, y: from.y + way * 400 }, 1, 0.5 * (1 - way));
    this.outline({ x: mix(from.x, to.left, way), y: mix(from.y, to.top, way), wide: mix(from.wide, to.width, way), high: mix(from.high, to.height, way) }, 1, mix(0.5, 0.3, way) * (1 - gone));
  }

  /** From the page it was on. His own words come from the lens, as his idea did, and new ones are written in place. */
  private fly({ from, kind }: VersionRow, home: Stroke, part: number, alpha: number, thick: number, seat: number): void {
    const { table, seats } = this.picture!;
    const way = ease(part);
    const isFrom = typeof from === "object" && seat >= 0;
    if (!isFrom && from !== "idea") {
      this.stroke([home[0], home[1], home[2] * settle(part)], kind === "title" ? "text" : "soft", alpha, thick);
      return;
    }
    const start: Stroke = isFrom ? table.place(seat, from.row.row, (seats[seat]?.rows.at(-1)?.row ?? 0) + 1, from.row.length) : [...table.lens, 4];
    const at: Stroke = [mix(start[0], home[0], way), mix(start[1], home[1], isFrom ? way : way ** 1.5) - (isFrom ? Math.sin(way * Math.PI) * 14 : 0), mix(start[2], home[2], way)];
    this.stroke(at, "accent", 1 - way ** 4, thick);
    this.stroke(at, "soft", alpha * way ** 4, thick);
  }

  /** Every scene goes to its card. What the card has no room for goes in under its last line. */
  private settle(row: VersionRow, home: Stroke, since: number, alpha: number, thick: number): void {
    const { version } = this.picture!;
    const place = this.places[row.group];
    const color: Color = row.kind === "title" ? "text" : "soft";
    const groups = (version.at(-1)?.group ?? 0) + 1;
    const start = LANDING.leaves + (row.group / groups) * 350;
    const way = ease(between(since, start, LANDING.lands - 350 + (row.group / groups) * 350));
    const go = (to: Stroke, bright: number, end: number): void => this.stroke([mix(home[0], to[0], way), mix(home[1], to[1], way), mix(home[2], to[2], way)], color, bright, mix(thick, end, way));
    if (!place) {
      this.stroke([home[0], home[1] + way * 400, home[2]], color, alpha * (1 - way), thick);
      return;
    }
    if (row.kind === "title") {
      if (place.title) go(place.title, alpha, 2);
      return;
    }
    const rows = version.filter((one) => one.group === row.group && one.kind !== "title");
    const index = rows.indexOf(row);
    const own = place.rows[index];
    const last = place.rows.at(-1) ?? place.title;
    if (own) go(own, mix(alpha, 0.6 * Math.sign(alpha), way), 1.8);
    else if (last) go([last[0], last[1] + 8, last[2]], alpha * (1 - way) ** 1.5, 1);
    // What is said first stands in the frame too, until there is a picture.
    for (const [at, said] of place.said.entries()) if (Math.floor((at / place.said.length) * rows.length) === index) go(said, alpha * way, 2);
  }
}
