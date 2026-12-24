import { type Click, clicksOf, type Film, isOnScreen, type Overlay, type Segment, type Span, type VideoPicture } from "../../apps/web/src/film/index.ts";

/** One slide of the file. */
export type Slide = {
  segment: Segment;
  /** The film frame it settles on: everything has moved in, and it waits here for the click. */
  frame: number;
  signs: Overlay[];
  /** The clip that plays on it, and the part of it that belongs here. */
  clip?: {
    picture: VideoPicture;
    /** How long it moves. After that, or when this is 0, a frame stands still. */
    frames: number;
    isHeard: boolean;
  };
  /** Moves on by itself after this long, in milliseconds. Without it, it waits for a click. */
  after?: number;
  notes: string[];
};

export type NotesOf = (click: Click, beatIds: ReadonlySet<string>) => string[];

/**
 * Turns a talk into slides, one for each click. Where the picture changes by itself between two clicks,
 * that is a slide of its own that moves on by itself.
 */
export function planSlides(film: Film, actions: ReadonlyMap<string, string> = new Map()): Slide[] {
  const speakers = new Set(film.beats.filter((beat) => !isOnScreen(beat)).map(({ speaker }) => speaker ?? ""));
  return clicksOf(film).flatMap((click) => {
    const end = click.at + click.frames;
    const views = viewsOf(film, click);
    return views.map(({ at, segment }, position): Slide => {
      const until = views[position + 1]?.at ?? end;
      const frame = until - 1;
      const spoken = click.beats.filter((beat) => (position === 0 || beat.at >= at) && beat.at < until);
      const notes = spoken.flatMap((beat) => {
        const action = actions.get(beat.id)?.trim();
        const line = beat.line.trim();
        // What is on the slide already is not something to say.
        const said = isOnScreen(beat) ? "" : speakers.size > 1 && beat.speaker ? `${beat.speaker}: ${line}` : line;
        return [...(action ? [`[${action}]`] : []), ...(said && line ? [said] : [])];
      });
      const { picture } = segment;
      const skipped = picture.type === "video" && !picture.hold ? Math.max(0, at - segment.at) : 0;
      return {
        segment, frame, notes,
        signs: signsAt(film, frame),
        ...(picture.type === "video" && { clip: clipOf(film, { ...picture, in: picture.in + skipped }, at, until) }),
        ...(until < end && { after: Math.round(((until - at) * 1000) / film.fps) }),
      };
    });
  });
}

function clipOf(film: Film, picture: VideoPicture, at: number, until: number): NonNullable<Slide["clip"]> {
  const { assetId } = picture;
  const isIn = (span: Span): boolean => span.at < until && span.at + span.frames > at;
  const moving = film.segments.filter((one) => isIn(one) && one.picture.type === "video" && !one.picture.hold);
  const frames = moving.reduce((sum, one) => sum + Math.min(until, one.at + one.frames) - Math.max(at, one.at), 0);
  // Its own sound is on the film only where he wants to hear it.
  return { picture, frames, isHeard: film.sounds.some((sound) => sound.assetId === assetId && isIn(sound)) };
}

const signsAt = (film: Film, frame: number): Overlay[] => film.overlays.filter(({ at, frames }) => frame >= at && frame < at + frames);

/** The different things to see between two clicks. A clip that carries on, or holds its last frame, is one. */
function viewsOf(film: Film, { at, frames }: Click): { at: number; segment: Segment }[] {
  const end = at + frames;
  const views: { at: number; segment: Segment }[] = [];
  let before: Segment | undefined;
  for (const segment of film.segments) {
    if (segment.at >= end || segment.at + segment.frames <= at) continue;
    const isSame = before && carriesOn(before, segment);
    before = segment;
    if (isSame) continue;
    const from = Math.max(at, segment.at);
    const until = Math.min(end, segment.at + segment.frames);
    // A sign that comes or goes by itself changes what there is to read. A clip can't be cut for one.
    const signs = segment.picture.type === "video" ? [] : film.overlays.flatMap((sign) => [sign.at, sign.at + sign.frames]);
    const starts = new Set([from, ...signs.filter((one) => one > from && one < until)]);
    for (const start of [...starts].sort((a, b) => a - b)) views.push({ at: start, segment });
  }
  return views;
}

function carriesOn({ picture: before, frames }: Segment, { picture: now }: Segment): boolean {
  if (before.type !== "video" || now.type !== "video" || before.assetId !== now.assetId) return false;
  const next = before.hold ? before.in : before.in + frames;
  return now.hold ? now.in >= next - 1 && now.in <= next : now.in === next;
}
