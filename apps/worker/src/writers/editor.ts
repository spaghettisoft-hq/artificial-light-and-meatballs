import { createHash } from "node:crypto";
import * as z from "zod/mini";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { withStandIns, writerAt } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { AgentError, type Model } from "../agents/types.ts";
import { fromVendor, signed, type Vendor } from "../providers/legacy.ts";
import { MeterRefused } from "../providers/meter.ts";
import { type JobContext, JobError } from "../job.ts";
import type { Snapshot } from "../snapshot.ts";
import { describeRow, type Row, rowsOf } from "./breakdown.ts";
import { briefFor, isWholeFilm, kitFor } from "./brief.ts";
import { Card } from "./card.ts";
import { WRITERS } from "./cast.ts";
import { type InRow, isHis, isInIt, isSaid, type Others, othersIn, plainly, withRows, wordsOf } from "./lines.ts";
import { castFilm } from "./casting.ts";
import { introduced, recast, rolesIn, rolesOf, strayRoles } from "./roles.ts";
import { called, describeUnseen } from "./shots.ts";
import { checkSwearing } from "./swearing.ts";

type Pitch = EntityOf<"pitch">;
type Line = DataOf<"pitch">["lines"][number];
type Part = NonNullable<DataOf<"pitch">["parts"]>[number];
type Other = NonNullable<Part["others"]>[number];

const MINUTES = 8;

const saidPart = z.object({
  name: z.string(), rows: z.array(z.string()), what: z.string(), isOpen: z.boolean(),
  lines: z.array(z.object({ take: z.string(), does: z.string(), speaker: z.string(), text: z.string(), action: z.string() })).check(z.minLength(1)),
});
const answer = z.object({
  title: z.string(), premise: z.string(), outline: z.array(z.string()),
  // Before the parts, because they are shown while they are being written.
  cast: z.array(z.object({ role: z.string(), name: z.string() })),
  parts: z.array(saidPart).check(z.minLength(1)),
  // Not in the parts. A model forgets the empty list of the last one, and then writes all of it again.
  others: z.array(z.object({ part: z.number(), take: z.string(), place: z.enum(["instead", "after"]), idea: z.string() })),
  // Writers name the people they invent themselves, and another way is no other person.
  people: z.array(z.object({ take: z.string(), name: z.string(), is: z.string() })),
  left: z.array(z.object({ row: z.string(), why: z.string() })), made: z.string(),
});
type Answer = z.infer<typeof answer>;
type Said = z.infer<typeof saidPart>;
type Way = Omit<Answer["others"][number], "part">;

/** The same while it is still being written, when anything may be missing. */
const partial = z.object({ title: z.catch(z.string(), ""), premise: z.catch(z.string(), ""), outline: z.catch(z.array(z.string()), []), cast: z.catch(z.array(z.object({ role: z.string(), name: z.string() })), []), parts: z.catch(z.array(z.unknown()), []) });

/**
 * One script made from all the takes of a round, part by part. It isn't told who wrote what, and whose words
 * a line has is worked out here and never taken from what it says. The script is there from the first word on,
 * so whoever is watching sees which part is being written.
 */
export async function makeScript(ctx: JobContext, now: Snapshot, round: number, editor: Vendor): Promise<Pitch> {
  const { writes, projectId, folder, signal } = ctx;
  const id = writes.idFor("script");
  const written = now.get("pitch", id);
  // The worker went down after the script was done and before its scenes were.
  if (written?.data.status === "ready") return written;
  const takes = now.list("pitch").filter(({ data }) => data.round === round && !data.madeFrom && ["ready", "picked"].includes(data.status));
  if (takes.length === 0) throw new JobError("None of the writers finished a draft, so there is nothing to make a script from. Ask for another round.");
  const desk = new Desk(now, mixed(takes, id));
  const first = await writerAt(fromVendor(editor) ?? "", signal);
  if (!first) throw new JobError("That editor doesn't work here.");
  const blank = { round, writer: signed(first), title: "", premise: "", lines: [], why: "", status: "writing", parts: [], madeFrom: [] } satisfies DataOf<"pitch">;
  if (!written) await writes.signedBy(WRITERS).change("start", "The editor started", [{ op: "create", kind: "pitch", id, projectId, data: blank }]);
  const idFor = (step: string): string => writes.idFor(`script/${step}`);
  let writing: Model = first;
  const card = new Card(ctx, id, (raw) => {
    const read = partial.safeParse(raw).data;
    if (!read) return undefined;
    // The last one is still being written, and half a mark is another line's.
    const done = read.parts.slice(0, -1).flatMap((one) => saidPart.safeParse(one).data ?? []);
    const { lines, parts } = desk.script({ parts: done, others: [], people: [], cast: read.cast }, idFor);
    return { writer: signed(writing), ...(read.title && { title: read.title }), ...(read.premise && { premise: read.premise }), outline: read.outline, lines, parts };
  });
  try {
    const role = page(await readRole("editor"), await readRole("kit"));
    const { model, said } = await firstWho(withStandIns(first, "json"), (one) => {
      writing = one;
      return askFor({ model: one, role, shape: answer, prompt: desk.prompt(), check: (each) => desk.check(each), onPart: (raw) => card.show(raw) }, { folder, signal, minutes: MINUTES, call: { jobId: ctx.jobId, attempt: ctx.attempt, step: "script" } });
    });
    const { lines, parts } = desk.script(said, idFor);
    const from = new Set(lines.map((line) => line.from));
    const left = desk.left(said.left);
    const data = {
      ...blank, writer: signed(model), title: said.title.trim(), premise: said.premise.trim(), why: said.made.trim(), status: "ready" as const,
      outline: parts.map(({ name }) => name), lines, parts, madeFrom: takes.map((take) => take.id).filter((take) => from.has(take)), ...(left.length > 0 && { left }),
    } satisfies DataOf<"pitch">;
    await castFilm(ctx, now, "casting", rolesIn(now, said.cast).flatMap(({ role, name }) => {
      const characterId = called([...now.cast, ...now.players], name)?.id;
      return characterId ? [{ role, characterId }] : [];
    }));
    await card.finish(data);
    return { ...(written ?? { id, kind: "pitch", projectId, rev: 1, deleted: false, updatedAt: "", updatedBy: { type: "agent", name: WRITERS } }), data };
  } catch (error) {
    signal.throwIfAborted();
    const why = error instanceof JobError || error instanceof MeterRefused ? error.message : "The editor walked out. Try again.";
    await card.finish({ status: "failed", why });
    throw error;
  }
}

/** The first who can. When one has used up its subscription, the next one does it. A no from ALM about money is for the director, so there it ends. */
export async function firstWho<T>(models: readonly Model[], ask: (model: Model) => Promise<T>): Promise<{ model: Model; said: T }> {
  const problems: string[] = [];
  for (const model of models) {
    try {
      return { model, said: await ask(model) };
    } catch (error) {
      if (error instanceof MeterRefused || !(error instanceof AgentError)) throw error;
      problems.push(error.message);
    }
  }
  throw new JobError(problems.join(" "));
}

/** The takes in an order that says nothing, and the same one when the job runs again. */
function mixed(takes: readonly Pitch[], seed: string): Pitch[] {
  const place = ({ id }: Pitch): string => createHash("sha256").update(`${seed}/${id}`).digest("hex");
  return takes.toSorted((a, b) => (place(a) < place(b) ? -1 : 1));
}

/** A line the editor can put in by its mark. */
type Marked = { speaker: string; text: string; action: string; from: string; row: string };
type Sheet = { mark: string; pitch: Pitch; parts: (Part & { mark: string; lines: Line[] })[] };

/** What lies in front of the editor, and what its marks mean. */
class Desk {
  private readonly now: Snapshot;
  private readonly rows: readonly Row[];
  private readonly kept: readonly { mark: string; line: Line; pitch: Pitch }[];
  private readonly sheets: readonly Sheet[];
  private readonly marked = new Map<string, Marked>();
  /** Said once. A word in an action isn't worth losing a script for. */
  private hasHeardOfRoles = false;

  constructor(now: Snapshot, takes: readonly Pitch[]) {
    this.now = now;
    this.rows = rowsOf(now, "idea");
    this.kept = keptIn(now);
    this.sheets = takes.map((pitch, index) => {
      const mark = String.fromCharCode(65 + index);
      return { mark, pitch, parts: partsOf(pitch).map((one, at) => ({ ...one, mark: `${mark}${at + 1}` })) };
    });
    for (const { mark, speaker, text } of this.rows) this.marked.set(mark, { speaker, text, action: "", from: "owner", row: mark });
    for (const { mark, line, pitch } of this.kept) this.marked.set(mark, markedAs(line, pitch));
    for (const { pitch, parts } of this.sheets) for (const { mark, lines } of parts) lines.forEach((line, at) => this.marked.set(`${mark}.${at + 1}`, markedAs(line, pitch)));
  }

  prompt(): string {
    const describePart = ({ mark, name, rows, what, approach, lines }: Sheet["parts"][number]): string =>
      [`### ${mark}. ${name}${rows.length > 0 ? ` (${rows.join(", ")})` : " (new)"}`, what, ...(approach ? [`What is different: ${approach}`] : []), ...lines.map((line, at) => `${mark}.${at + 1} ${described(line)}`), ""].join("\n");
    return page(
      briefFor(this.now),
      part("Their idea, row by row", this.rows.map(describeRow)),
      part("Who may not be seen or named", describeUnseen(this.now)),
      part("Lines they kept", this.kept.map(({ mark, line }) => `${mark}. ${described(line)}`)),
      part("The takes", this.sheets.map(({ mark, pitch: { data }, parts }) => [`## Take ${mark}: “${data.title}”`, "", data.premise, "", ...parts.map(describePart)].join("\n"))),
    );
  }

  /** The script with the words back in it, and the other ways that really are other ones. */
  script({ parts, others, people, cast }: Pick<Answer, "parts" | "others" | "people" | "cast">, idFor: (step: string) => string): { lines: Line[]; parts: Part[] } {
    const roles = rolesOf(this.now, cast);
    // Before anything is compared. With one "Host" left in it, she and Gail are two people.
    const written = introduced(parts.map(({ lines }, index) => lines.flatMap((line, at) => this.line(line, { id: idFor(`line/${index}/${at}`), part: idFor(`part/${index}`) })).map((line) => recast(line, roles))), roles);
    const isOther = othersIn(this.now, written.flat());
    const made = parts.map((one, index) => {
      const { name, rows, what } = one;
      const partId = idFor(`part/${index}`);
      const own = written[index] ?? [];
      const named = others.filter(({ part: number }) => number === index + 1);
      const other = [...this.others(this.waysFor(one, named, own), people, { here: new Set(this.known(rows)), own }), ...this.whatHeWrote(one, own, isOther)].map((way) => ({ ...way, lines: way.lines.map((line) => recast(line, roles)) })).filter((way) => way.lines.length > 0 && (way.place === "after" || !isInIt(way.lines, own, isOther)))
        .map((way, which): Other => ({ ...way, lines: way.lines.map((line, at) => ({ ...line, id: idFor(`other/${index}/${which}/${at}`), kept: false, part: partId })) }));
      return { lines: own, part: { id: partId, name: name.trim(), what: what.trim(), rows: this.known(rows), ...(other.length > 0 && { others: other }) } };
    });
    return { lines: made.flatMap(({ lines }) => lines), parts: made.map((one) => one.part) };
  }

  left(said: Answer["left"]): NonNullable<DataOf<"pitch">["left"]> {
    return said.flatMap(({ row, why }) => {
      const text = this.rows.find(({ mark }) => mark === row.trim())?.text;
      return text ? [{ text, why: why.trim() }] : [];
    });
  }

  /** What is wrong with an answer, so the editor can mend it. */
  check({ parts, left, cast }: Answer): string | undefined {
    const lines = parts.flatMap((one) => one.lines);
    const takes = lines.map(({ take }) => take.trim()).filter(Boolean);
    const covered = new Set([...parts.flatMap(({ rows }) => rows), ...left.map(({ row }) => row)].map((row) => row.trim()));
    const list = (marks: readonly string[], what: string) => marks.length > 0 && `${[...new Set(marks)].join(", ")} ${what}`;
    const isKnown = (name: string): boolean => called([...this.now.cast, ...this.now.players], name) !== undefined;
    const wrong = [
      list(cast.filter(({ name }) => !isKnown(name)).map(({ name }) => `“${name}”`), "in `cast` is nobody in the brief"),
      list(cast.filter((one) => isKnown(one.name) && rolesIn(this.now, [one]).length === 0).map(({ role }) => `“${role}”`), "in `cast` is no role they describe but somebody they call by name, so they stay who they are"),
      list(takes.filter((take) => !this.marked.has(take)), "is no line"),
      list(this.rows.map(({ mark }) => mark).filter((mark) => !covered.has(mark)), "is in no part's `rows` and not in `left`"),
      list(this.kept.map(({ mark }) => mark).filter((mark) => takes.filter((take) => take === mark).length !== 1), "has to be in the script exactly once"),
    ];
    // A line he kept is in it whatever it says.
    const kept = new Set(this.kept.map(({ mark }) => mark));
    const said = lines.filter(({ take }) => !kept.has(take.trim())).map(({ take, text, action }) => ({ text: this.marked.get(take.trim())?.text ?? text, action }));
    const script = this.script({ parts, others: [], people: [], cast }, (step) => step).lines;
    const stray = this.hasHeardOfRoles ? undefined : strayRoles(this.now, script.map(({ speaker = "" }) => speaker), script.flatMap(({ action }) => (action && !isHis(this.now, action) ? action : [])));
    this.hasHeardOfRoles ||= stray !== undefined;
    return [...wrong, checkSwearing(kitFor(this.now), said), stray].filter(Boolean).join("; ") || undefined;
  }

  /**
   * The other ways the editor named, and where the director left something open also the takes it forgot, because there he
   * reads what everybody made of it. In a short idea all of it is open, and then only the editor's choice counts.
   */
  private waysFor({ rows, isOpen, lines }: Said, named: readonly Way[], own: readonly Line[]): Way[] {
    // A row of his that only says roughly what somebody says is open, whatever the editor thinks.
    const open = new Set(lines.flatMap(({ does, text }) => (text.trim() ? this.known([does]) : [])));
    if ((!isOpen && open.size === 0) || !isWholeFilm(this.now)) return [...named];
    const here = new Set(this.known(rows));
    const written = new Set(own.filter(({ from }) => from !== "owner").map(wordsOf));
    const forgotten = this.sheets.flatMap(({ parts }) => {
      const same = parts.filter((one) => one.rows.some((row) => here.has(row)) && one.lines.some(({ text }) => text));
      const isThere = same.some((one) => named.some(({ take }) => this.partAt(take)?.one === one) || one.lines.some((line) => line.text && written.has(wordsOf(line))));
      if (!same[0] || isThere) return [];
      const idea = same.find(({ approach }) => approach)?.approach ?? firstWords(same.flatMap((one) => one.lines), open.size > 0 ? open : here);
      return [{ take: same[0].mark, place: "instead" as const, idea }];
    });
    return [...named, ...forgotten];
  }

  /** The part of a take that a mark means. One of a line in it means the same. */
  private partAt(mark: string): { pitch: Pitch; one: Sheet["parts"][number] } | undefined {
    const [wanted] = mark.trim().split(".");
    return this.sheets.flatMap(({ pitch, parts }) => parts.map((one) => ({ pitch, one }))).find(({ one }) => one.mark === wanted);
  }

  private known(rows: readonly string[]): string[] {
    return rows.map((row) => row.trim()).filter((row) => this.rows.some(({ mark }) => mark === row));
  }

  private line(said: Said["lines"][number], { id, part: partId }: { id: string; part: string }): Line[] {
    const taken = this.marked.get(said.take.trim());
    const isRow = taken?.from === "owner";
    const speaker = (isRow && taken.speaker) || said.speaker.trim() || (taken?.speaker ?? "");
    const action = said.action.trim() || (taken?.action ?? "");
    const text = taken?.text ?? said.text.trim();
    if (!text && !action) return [];
    // A silent line that somebody changed is somebody else's.
    const isAsItWas = taken && (taken.text || plainly(taken.action) === plainly(action));
    const from = isAsItWas && !isHis(this.now, text) ? taken.from : this.whose(text || action);
    const row = this.known([said.does])[0] ?? taken?.row;
    return [{ id, text: text.trim(), kept: false, part: partId, from, ...(speaker && { speaker }), ...(action && { action }), ...(row && { row }) }];
  }

  /** Word for word, or it is the editor's. A word or two of his are in every sentence. */
  private whose(words: string): string {
    if (isHis(this.now, words)) return "owner";
    return this.sheets.find(({ pitch }) => pitch.data.lines.some((line) => wordsOf(line) === plainly(words)))?.pitch.id ?? "editor";
  }

  /**
   * Writers cut the film into other parts than the editor does. So a way is all that a take has for the rows played
   * `here`, and none of what it has for others, which the script plays elsewhere or left out. For a row it doesn't
   * have it gets the script's own lines. Swapped in, nothing comes twice and nothing is lost.
   */
  private others(said: readonly Way[], people: Answer["people"], { here, own }: { here: ReadonlySet<string>; own: readonly Line[] }): Other[] {
    // An idea of a few sentences is in every part, so there a row says nothing.
    const isWhole = isWholeFilm(this.now);
    const found = said.flatMap(({ take, place, idea }) => {
      const at = this.partAt(take);
      return at ? [{ at, place, idea }] : [];
    });
    // What a take does with other rows of his is no way of this part.
    const about = found.filter(({ at: { one } }) => !isWhole || this.known(one.rows).length === 0 || one.rows.some((row) => here.has(row)));
    const ways = about.map(({ at: { pitch, one }, place, idea }) => {
      // One that tells something of his too would play it twice after the script's.
      const isInstead = place === "instead" || this.known(one.rows).length > 0;
      const all = isInstead && isWhole ? this.sheets.flatMap(({ parts }) => (parts.includes(one) ? parts.filter((each) => each === one || each.rows.some((row) => here.has(row))) : [])) : [one];
      return { pitch, all, isInstead, idea };
    });
    return ways.filter((way, index) => ways.findIndex((one) => one.all.some((each) => way.all.includes(each))) === index)
      .map(({ pitch, all, isInstead, idea }) => {
        const names = people.filter(({ take }) => this.sheets.some((sheet) => sheet.pitch === pitch && sheet.mark === take.trim()));
        const lines = all.flatMap((one) => withRows(one.lines.map((line) => renamed(line, names)))).filter(({ row }) => !isWhole || this.known([row]).length === 0 || here.has(row));
        return { from: pitch.id, idea: idea.trim(), place: isInstead ? "instead" : "after", lines: (isInstead && isWhole ? this.filledUp(lines, withRows(own)) : lines).map(({ line }) => line) };
      });
  }

  /** The lines of a way, with the script's own where it has none for a row of his, and what nobody says in between. */
  private filledUp(way: readonly InRow[], own: readonly InRow[]): readonly InRow[] {
    if (way.length === 0) return way;
    const at = (row: string): number => this.rows.findIndex(({ mark }) => mark === row);
    const has = new Set(way.map(({ row }) => row));
    return own.filter(({ row }) => row && !has.has(row)).reduce<readonly InRow[]>((lines, one) => {
      const next = lines.findIndex(({ row }) => at(row) > at(one.row));
      return next < 0 ? [...lines, one] : lines.toSpliced(next, 0, one);
    }, way);
  }

  /**
   * His own version, where the script says something else than he wrote. Only tidied up, it is still what he wrote.
   * What he only described, such as "says something nobody understands", is no line, so there the script's own stay.
   */
  private whatHeWrote({ rows, lines }: Said, own: readonly Line[], isOther: Others): Other[] {
    // Where the script plays a row of his without a word, he wrote what happens, whether the editor says so or not.
    const isSilent = (row: string): boolean => own.some((line) => line.row === row) && own.every((line) => line.row !== row || !line.text);
    const described = new Set([...this.known(lines.map(({ does }) => does)), ...this.known(rows).filter(isSilent)]);
    const his = this.rows.filter(({ mark, kind }) => kind === "said" && rows.some((row) => row.trim() === mark) && !described.has(mark));
    if (isSaid(his, own, isOther)) return [];
    const way = his.map(({ mark, speaker, text }) => ({ row: mark, line: { id: mark, text, kept: false, from: "owner", row: mark, ...(speaker && { speaker }) } }));
    const stay = withRows(own).filter(({ line }) => line.row && described.has(line.row));
    return [{ from: "owner", place: "instead", idea: "What you wrote", lines: this.filledUp(way, stay).map(({ line }) => line) }];
  }
}

/** Every line he kept, from any round, as on his page. */
function keptIn(now: Snapshot): { mark: string; line: Line; pitch: Pitch }[] {
  return now.list("pitch").filter(({ data }) => !data.madeFrom).sort((a, b) => a.data.round - b.data.round || (a.id < b.id ? -1 : 1))
    .flatMap((pitch) => pitch.data.lines.filter((line) => line.kept && line.text !== "").map((line) => ({ line, pitch })))
    .map((one, index) => ({ mark: `K${index + 1}`, ...one }));
}

/** One from before there were parts is one part. */
function partsOf({ data: { parts, lines, title, premise } }: Pitch): (Part & { lines: Line[] })[] {
  if (!parts) return [{ id: "", name: title, what: premise, rows: [], lines }];
  return parts.map((one) => ({ ...one, lines: lines.filter((line) => line.part === one.id) })).filter((one) => one.lines.length > 0);
}

/** A line with the people called what the script calls them. */
function renamed(line: Line, names: readonly { name: string; is: string }[]): Line {
  const known = new Map(names.flatMap(({ name, is }) => (name.trim() && is.trim() ? [[name.trim(), is.trim()] as const] : [])));
  if (known.size === 0) return line;
  // Longest first, and all at once, so two who swap names don't become one. A small letter is a word, as in "the senator".
  const any = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...known.keys()].toSorted((a, b) => b.length - a.length).map((name) => name.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}])`, "gu");
  const put = (text: string): string => text.replace(any, (name) => known.get(name) ?? name);
  return { ...line, text: put(line.text), ...(line.speaker && { speaker: put(line.speaker) }), ...(line.action && { action: put(line.action) }) };
}

/** What a way begins with, when nobody said how it is different. */
function firstWords(lines: readonly Line[], rows: ReadonlySet<string>): string {
  const own = withRows(lines).filter(({ line, row }) => line.text && (!row || rows.has(row))).map(({ line }) => line.text);
  const words = own.toSorted((a, b) => b.length - a.length)[0]?.split(/\s+/) ?? [];
  return `“${words.slice(0, WORDS_SHOWN).join(" ")}${words.length > WORDS_SHOWN ? "…" : ""}”`;
}
const WORDS_SHOWN = 8;

const markedAs = ({ speaker = "", text, action = "", row = "" }: Line, { id }: Pitch): Marked => ({ speaker, text, action, from: id, row });
const described = ({ speaker, text, action }: Line): string => `${speaker ? `${speaker}: ` : ""}${text}${action ? ` (${action})` : ""}`;

