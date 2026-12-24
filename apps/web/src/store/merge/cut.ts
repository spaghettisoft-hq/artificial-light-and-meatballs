import type { Mix, Section } from "../../protocol";
import { hasOtherScheme, isLook, isPaint } from "../looks";
import { same } from "../same";
import { type Fields, type Later, mergeFields, mergeLists, pick, type Tie } from "./three-way";
import { type Clip, type Layout, layoutOf, placeOf, plays, shotOf, type Slice, sliced, type Span, type Spot, spotOf, spread, type Timeline, type Track, unsliced } from "./timeline";

/** A sound, a sign, a caption or a silence, by its spot in a shot. */
type Placed = { id: string; spot: Spot };
type Sound = Placed & Omit<Clip, "at">;
type Strand = { id: string; head: Omit<Track, "clips">; slices: Slice[]; sounds: Sound[] };
type Side = { cut: Timeline; layout: Layout };
type Words = Record<string, string>;

/**
 * Puts together what two people made of the same cut. `was` is what both started from. What only one of
 * them changed is kept, down to one line of a card. Where both changed the same thing mine wins, and
 * `ties` has the words that mine went over.
 */
export function mergeCut(was: Timeline, mine: Timeline, theirs: Timeline, later: Later = "theirs"): { cut: Timeline; ties: Tie[] } {
  if (same(mine, was) || same(mine, theirs)) return { cut: theirs, ties: [] };
  if (same(theirs, was)) return { cut: mine, ties: [] };
  return new CutMerge(later, was, mine, theirs).run();
}

class CutMerge {
  private readonly ties: Tie[] = [];
  private readonly was: Side;
  private readonly mine: Side;
  private readonly theirs: Side;
  /** Shots that both changed, and somebody split or made into something else. They are as I have them. */
  private readonly taken = new Set<string>();
  private readonly sections: Section[];
  private readonly now: Layout;

  constructor(
    private readonly later: Later,
    ...sides: [was: Timeline, mine: Timeline, theirs: Timeline]
  ) {
    const known = new Set(sides[0].sections.map(({ id }) => id));
    const [was, mine, theirs] = sides.map((cut) => ({ cut, layout: layoutOf(cut.sections, known) })) as [Side, Side, Side];
    this.was = was;
    this.mine = mine;
    this.theirs = theirs;
    this.sections = this.mergeSections(known);
    this.now = layoutOf(this.sections, known);
  }

  run(): { cut: Timeline; ties: Tie[] } {
    const { sections, ties } = this;
    const mix = this.mergeMix();
    const signs = this.mergeSpans(({ signs: list }) => list);
    const captions = this.mergeSpans(({ captions: list }) => list);
    return { cut: { sections, mix, ...(signs && { signs }), ...(captions && { captions }) }, ties };
  }

  private mergeSections(known: ReadonlySet<string>): Section[] {
    const { was, mine } = this;
    const written = this.shotsWrittenOn();
    const merged = mergeLists<Section>(
      { was: was.cut.sections, mine: mine.cut.sections, theirs: this.withMyShots(known) },
      {
        later: this.later,
        one: (a, b, c) => this.mergeShot(a, b, c),
        isMine: (a, b) => !same(a, b) || written.has(a.id),
        onLost: (a, c) => this.mergeText(textOf(a), {}, textOf(c)),
      },
    );
    // Each of us took out the last shot that the other left. A film keeps one, and it is mine.
    return merged.length > 0 ? merged : [...mine.cut.sections];
  }

  /**
   * Two splits put together play some frames twice, and one take's frames mean nothing in another. So
   * when both changed a shot, and one of them split it or changed what it shows, all of it is mine.
   * This is their cut with my shots in it.
   */
  private withMyShots(known: ReadonlySet<string>): Section[] {
    const piecesOf = (list: readonly Section[], shot: string) => list.filter(({ id }) => shotOf(id, known) === shot).sort((a, b) => (a.id < b.id ? -1 : 1));
    let sections = [...this.theirs.cut.sections];
    for (const old of this.was.cut.sections) {
      const [own, other] = [piecesOf(this.mine.cut.sections, old.id), piecesOf(sections, old.id)];
      if (same(own, [old]) || same(other, [old]) || same(own, other)) continue;
      if ([...own, ...other].every((each) => each.id === old.id && thingOf(each) === thingOf(old))) continue;
      this.taken.add(old.id);
      const first = own.find(({ id }) => id === old.id);
      const place = sections.find((each) => other.includes(each));
      sections = sections.flatMap((each) => (each === place && first ? [first] : other.includes(each) ? [] : [each]));
      if (other.length > 0) this.noteReplaced(old, own, other);
    }
    return sections;
  }

  /** All of a shot is mine. Says which words of theirs are not on it, or that the shot was another. */
  private noteReplaced(was: Section, mine: readonly Section[], theirs: readonly Section[]): void {
    const seen = new Set([was, ...mine].flatMap((each) => linesOf(each).map(([, words]) => words)));
    const own = mine.flatMap(linesOf);
    const lost = theirs.flatMap(linesOf).filter(([, words]) => !seen.has(words));
    for (const [slot, words] of lost) this.ties.push({ mine: (own.find(([name]) => name === slot) ?? own[0])?.[1] ?? "", theirs: words });
    if (lost.length === 0) this.ties.push({ shot: true });
  }

  /** Both still have the same thing here, so every field of it can come from either. */
  private mergeShot(was: Section, mine: Section, theirs: Section): Section {
    const text = mine.type === "card" && { text: this.mergeText(textOf(was), textOf(mine), textOf(theirs)) };
    return { ...mergeFields(was, mine, theirs), ...text, ...mergeEnds(was, mine, theirs) } as Section;
  }

  /** The shots that I wrote a caption or a sign on. */
  private shotsWrittenOn(): Set<string> {
    const { was, mine } = this;
    const writtenOver = ({ cut }: Side) => [...(cut.signs ?? []), ...(cut.captions ?? [])];
    const old = new Map(writtenOver(was).map((line) => [line.id, line]));
    return new Set(
      writtenOver(mine).flatMap(({ id, text }) => {
        const line = old.get(id);
        return line && !same(line.text, text) ? [spotOf(was.layout, line.at).shot] : [];
      }),
    );
  }

  private mergeText(was: Words, mine: Words, theirs: Words): Words {
    for (const [slot, words] of Object.entries(theirs)) if (!isLook(slot)) this.noteTie(was[slot], mine[slot], words);
    const merged = mergeFields(was, mine, theirs) as Words;
    const painter = hasOtherScheme(was, mine) ? mine : hasOtherScheme(was, theirs) ? theirs : undefined;
    if (!painter) return merged;
    // Whoever chose the scheme chose every color with it. One of the other's could be the ground itself.
    const painted = (words: Words, isWanted: boolean) => Object.entries(words).filter(([slot]) => isPaint(slot) === isWanted);
    return Object.fromEntries([...painted(merged, false), ...painted(painter, true)]);
  }

  private noteTie(was: string | undefined, mine: string | undefined, theirs: string): void {
    if (theirs.trim() && theirs !== was && mine !== was && mine !== theirs) this.ties.push({ mine: mine ?? "", theirs });
  }

  // Things in shots

  /** They took this shot out and I changed it, so it is still here, and so is what was on it. */
  private isBack(shot: string): boolean {
    const has = ({ pieces }: Layout) => pieces.some((each) => each.shot === shot);
    return has(this.was.layout) && !has(this.theirs.layout) && has(this.now);
  }

  private withBack<T extends { id: string }>(was: readonly T[], theirs: readonly T[], shotOf: (each: T) => string): T[] {
    return [...theirs, ...was.filter((each) => this.isBack(shotOf(each)) && !theirs.some(({ id }) => id === each.id))];
  }

  /** Whether somebody moved it by hand. When its shot is trimmed, moved or split it goes along, and that is no change to it. */
  private isMoved({ spot: was }: Placed, { spot }: Placed, side: Layout): boolean {
    return placeOf(side, was) !== placeOf(side, spot);
  }

  /** Things go when their shot goes. Music doesn't, and stays where it was in the film. */
  private mergePlaced<T extends Placed>(was: readonly T[], mine: readonly T[], theirs: readonly T[], { blank, isMusic = false }: { blank?: T; isMusic?: boolean } = {}): (T & { at: number })[] {
    const merged = mergeLists<T>(
      { was, mine, theirs: this.withBack(was, theirs, ({ spot }) => spot.shot) },
      {
        ...(blank && { blank }),
        later: this.later,
        // Where it is doesn't count. A thing they took out doesn't come back because I cut the film elsewhere.
        isMine: ({ spot: _, ...a }, { spot: __, ...b }) => !same(a, b),
        onLost: (a, c) => this.mergeWords(a, undefined, c),
        one: (a, b, c) => {
          const spot = a === blank || this.isMoved(a, b, this.mine.layout) ? b.spot : this.isMoved(a, c, this.theirs.layout) ? c.spot : a.spot;
          const place = [spot, b.spot, c.spot].find((each) => (this.taken.has(each.shot) ? plays(this.now, each) : placeOf(this.now, each) !== undefined)) ?? b.spot;
          return { ...(this.isAnotherSign(a, b, c) ? b : { ...mergeFields(a, b, c), ...this.mergeWords(a, b, c) }), spot: place } as T;
        },
      },
    );
    const isLost = ({ id, spot }: T) => this.taken.has(spot.shot) && !plays(this.now, spot) && !mine.some((each) => each.id === id);
    return merged.flatMap((each) => {
      // They put it on a piece that is not in the film any more.
      if (!isMusic && isLost(each)) return [];
      const at = placeOf(this.now, each.spot) ?? (isMusic ? Math.min(placeOf(this.was.layout, each.spot) ?? 0, this.now.end - 1) : undefined);
      return at === undefined ? [] : [{ ...each, at }];
    });
  }

  /** One of us chose another style for a sign that the other changed too. Its lines only make sense in their own style, so all of it is mine. */
  private isAnotherSign(was: Fields, mine: Fields, theirs: Fields): boolean {
    const styled = ({ template, text }: Fields): Fields => ({ template, text });
    const [a, b, c] = [styled(was), styled(mine), styled(theirs)];
    if ((b.template === a.template && c.template === a.template) || same(a, b) || same(a, c) || same(b, c)) return false;
    const seen = new Set([a, b].flatMap(({ text }) => Object.values((text ?? {}) as Words)));
    const lost = Object.entries((c.text ?? {}) as Words).filter(([slot, words]) => !isLook(slot) && words.trim() && !seen.has(words));
    for (const [slot, words] of lost) this.ties.push({ mine: ((b.text ?? {}) as Words)[slot] ?? "", theirs: words });
    if (lost.length === 0) this.ties.push({ shot: true });
    return true;
  }

  private mergeWords(was: Fields, mine: Fields | undefined, theirs: Fields): Fields {
    const [a, b, c] = [was.text, mine?.text, theirs.text];
    if (typeof c === "string") {
      this.noteTie(typeof a === "string" ? a : undefined, typeof b === "string" ? b : undefined, c);
      return {};
    }
    return c ? { text: this.mergeText((a ?? {}) as Words, (b ?? {}) as Words, c as Words) } : {};
  }

  private mergeSpans<T extends Span & { id: string }>(list: (cut: Timeline) => readonly T[] | undefined): T[] | undefined {
    const { was, mine, theirs, now } = this;
    if (![mine, theirs].some(({ cut }) => list(cut))) return undefined;
    const read = ({ cut, layout }: Side) => (list(cut) ?? []).map(({ at, ...rest }) => ({ ...rest, spot: spotOf(layout, at) }));
    return this.mergePlaced(read(was), read(mine), read(theirs))
      .map(({ spot: _, ...each }) => ({ ...each, frames: Math.min(each.frames, now.end - each.at) }) as unknown as T)
      .sort((a, b) => a.at - b.at);
  }

  // The mix

  private mergeMix(): Mix {
    const { was, mine, theirs } = this;
    const mixes = { was: was.cut.mix, mine: mine.cut.mix, theirs: theirs.cut.mix };
    const scores = mergeLists({ was: mixes.was.scores, mine: mixes.mine.scores, theirs: mixes.theirs.scores }, { later: this.later, one: (a, b, c) => mergeFields(a, b, c) as typeof a });
    const active = pick(mixes.was.activeScoreId, mixes.mine.activeScoreId, mixes.theirs.activeScoreId);
    // They took it off the list and I chose it.
    const chosen = scores.some(({ id }) => id === active) ? undefined : mixes.mine.scores.find(({ id }) => id === active);
    const stops = this.mergeStops();
    return {
      tracks: this.mergeTracks(),
      scores: chosen ? [...scores, chosen] : scores,
      ...(active !== undefined && { activeScoreId: active }),
      ...(stops && { stops }),
      duckDb: pick(mixes.was.duckDb, mixes.mine.duckDb, mixes.theirs.duckDb),
      targetLufs: pick(mixes.was.targetLufs, mixes.mine.targetLufs, mixes.theirs.targetLufs),
    };
  }

  /** A silence has no id. It is the same one when it is still at the same moment. */
  private mergeStops(): Span[] | undefined {
    const { was } = this;
    const old = (was.cut.mix.stops ?? []).map(({ at }) => spotOf(was.layout, at));
    const known = (layout: Layout, at: number) => old.findIndex((spot) => placeOf(layout, spot) === at);
    const list = (cut: Timeline) => {
      const layout = [this.was, this.mine, this.theirs].find((side) => side.cut === cut)?.layout ?? was.layout;
      return cut.mix.stops?.map((stop) => {
        const index = known(layout, stop.at);
        const { shot, frame } = spotOf(layout, stop.at);
        return { ...stop, id: index < 0 ? `${shot}/${frame}` : String(index) };
      });
    };
    return this.mergeSpans(list)?.map(({ at, frames }) => ({ at, frames }));
  }

  private mergeTracks(): Track[] {
    const [was, mine, theirs] = [this.was, this.mine, this.theirs].map((side) => side.cut.mix.tracks.map((track) => strandOf(track, side.layout))) as [Strand[], Strand[], Strand[]];
    // Both can add the track for their first sound. It has the same id then.
    const blank: Strand = { id: "", head: {} as Strand["head"], slices: [], sounds: [] };
    const known = (list: readonly Strand[], id: string) => list.find((each) => each.id === id);
    return mergeLists<Strand>({ was, mine, theirs }, { blank, one: (a, b, c) => ({ ...b, head: mergeFields(a.head, b.head, c.head) as Strand["head"] }) }).map(({ id, head }) => {
      const [a, b, c] = [known(was, id), known(mine, id), known(theirs, id)];
      // One of them took the whole track out and the other changed it, so it stays as the other has it.
      const old = a ?? blank;
      const [own, other] = [b ?? old, c ?? old];
      const slices = this.mergeSlices(old.slices, own.slices, other.slices);
      const sounds = this.mergePlaced<Sound>(old.sounds, own.sounds, other.sounds, { blank: NO_SOUND, isMusic: head.role === "music" });
      const whole = sounds.map(({ id: _, spot: __, ...clip }): Clip => clip).sort((one, two) => one.at - two.at);
      return { ...head, clips: [...unsliced(this.now, slices), ...whole] };
    });
  }

  private mergeSlices(was: readonly Slice[], mine: readonly Slice[], theirs: readonly Slice[]): Slice[] {
    const isKnown = ({ shot, assetId }: Slice) => was.some((each) => each.shot === shot && each.assetId === assetId);
    // Where my pieces stay, so does the sound of their picture. Of theirs, only what they added goes on.
    const other = theirs.filter((each) => !this.taken.has(each.shot) || (!isKnown(each) && !this.isPictures(each, this.theirs)));
    const own = mine.filter((each) => this.taken.has(each.shot) && !other.some(({ id }) => id === each.id));
    const ownFields = ({ slip: _, from: __, to: ___, ...rest }: Slice) => rest;
    const merged = mergeLists<Slice>(
      { was, mine, theirs: this.withBack(was, [...other, ...own], ({ shot }) => shot) },
      { one: (a, b, c) => mergeFields(a, b, c) as Slice, blank: NO_SLICE, isMine: (a, b) => !same(ownFields(a), ownFields(b)) },
    );
    return merged.flatMap((slice) => {
      const isIn = (list: readonly Slice[]) => list.some(({ id }) => id === slice.id);
      const isOne = isIn(mine) !== isIn(other) && !isIn(own);
      const side = isIn(mine) ? this.mine : this.theirs;
      // One of them put a sound under a shot that the other has split. It lies under all of it.
      return isOne && !isKnown(slice) && !this.isPictures(slice, side) ? spread(slice, side.layout, this.now) : [slice];
    });
  }

  private isPictures({ piece, assetId }: Slice, { cut }: Side): boolean {
    const section = cut.sections.find(({ id }) => id === piece);
    return section !== undefined && section.type !== "card" && section.assetId === assetId;
  }
}

const NO_SLICE = {} as Slice;
const NO_SOUND = {} as Sound;

const textOf = (section: Section | undefined): Words => (section?.type === "card" ? section.text : {});

/** What a section is. Its other fields only make sense with this one. */
const thingOf = (section: Section): string => `${section.type}/${section.type === "card" ? section.template : section.assetId}/${section.type === "clip" && section.hold === true}`;

/** The words on a card, by line. */
const linesOf = (section: Section): [slot: string, words: string][] => Object.entries(textOf(section)).filter(([slot, words]) => !isLook(slot) && words.trim());

/** The start and the end of a clip are two things. My end and their start leave out what either of us cut. */
function mergeEnds(was: Section, mine: Section, theirs: Section): { in: number; frames: number } | undefined {
  if (was.type !== "clip" || mine.type !== "clip" || theirs.type !== "clip") return undefined;
  const start = pick(was.in, mine.in, theirs.in);
  const end = pick(was.in + was.frames, mine.in + mine.frames, theirs.in + theirs.frames);
  return end > start ? { in: start, frames: end - start } : { in: mine.in, frames: mine.frames };
}

/** Dialogue and effects are cut with the picture. A voice and music are whole, and start in a shot. */
function strandOf({ clips, ...head }: Track, layout: Layout): Strand {
  if (head.role === "dialogue" || head.role === "effects") return { id: head.id, head, slices: sliced(layout, clips), sounds: [] };
  const counts = new Map<string, number>();
  const sounds = clips
    .toSorted((a, b) => a.at - b.at)
    .map(({ at, ...clip }): Sound => {
      const count = counts.get(clip.assetId) ?? 0;
      counts.set(clip.assetId, count + 1);
      return { ...clip, id: `${clip.assetId}/${count}`, spot: spotOf(layout, at) };
    });
  return { id: head.id, head, slices: [], sounds };
}
