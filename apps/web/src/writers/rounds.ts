import { startWork } from "../crew/jobs";
import { type EntityOf, newId } from "../protocol";
import { settingsIn, type Vendor } from "../protocol/settings";
import type { Store } from "../store";
import { ideaMark } from "./idea-mark";

export type Pitch = EntityOf<"pitch">;
export type Line = Pitch["data"]["lines"][number];

/** Each vendor keeps its place on the table, so a card never moves when another arrives. */
const SEATS = ["anthropic", "openai", "google"];
export const writerNames: Readonly<Record<Vendor, string>> = { anthropic: "Claude", openai: "GPT", google: "Gemini" };

export const writerName = ({ data: { writer } }: Pitch): string => (writer.vendor in writerNames ? writerNames[writer.vendor as Vendor] : writer.vendor);

/** The one script made from the takes of a round, and not somebody's take. */
export const isScript = ({ data }: Pitch): boolean => data.madeFrom !== undefined;

export function roundOf(pitches: readonly Pitch[], round: number): Pitch[] {
  const seat = ({ data }: Pitch): number => SEATS.indexOf(data.writer.vendor);
  return pitches.filter((one) => one.data.round === round && !isScript(one)).sort((a, b) => seat(a) - seat(b));
}

/** Who writes now: whoever the round that is going began with, or else whoever he set for the next one. */
export function writersOn(store: Store, projectId: string): readonly Vendor[] {
  const going = store.list("job", projectId).find(({ data }) => data.type === "pitch" && (data.status === "queued" || data.status === "running"));
  return writersIn(store, going?.data.input);
}

/** Who writes in a round, by what its job started with. Until the studio has it, that is whoever he set. */
export const writersIn = (store: Store, input: EntityOf<"job">["data"]["input"] | undefined): readonly Vendor[] => (input?.settings ? settingsIn(input) : store.settings.now).writers;

export const lastRound = (pitches: readonly Pitch[]): number => pitches.reduce((last, { data }) => Math.max(last, data.round), 0);

export type Kept = { pitch: Pitch; line: Line };

/** Every line he kept, from any round, in the order the pitches came. */
export const keptIn = (pitches: readonly Pitch[]): Kept[] =>
  [...pitches].sort((a, b) => a.data.round - b.data.round).flatMap((pitch) => pitch.data.lines.filter((line) => line.kept).map((line) => ({ pitch, line })));

/** The pitch he seems to like best: the one with the most lines he kept. */
export function favorite(pitches: readonly Pitch[]): Pitch | undefined {
  const count = ({ data }: Pitch): number => data.lines.filter((line) => line.kept).length;
  const [best] = [...pitches].sort((a, b) => count(b) - count(a));
  return best && count(best) > 0 ? best : undefined;
}

/** Keeps a line, or lets go of it. */
export function toggleLine(store: Store, pitchId: string, lineId: string): void {
  const pitch = store.get("pitch", pitchId);
  const line = pitch?.data.lines.find(({ id }) => id === lineId);
  if (!pitch || !line) return;
  const lines = pitch.data.lines.map((one) => (one === line ? { ...one, kept: !one.kept } : one));
  store.change(line.kept ? "Let a line go" : "Keep a line", (tx) => tx.patch("pitch", pitchId, { lines }));
}

/** A line may have grown since he pressed it. When a writer starts over, the same place holds another one. */
export const isSameLine = (early: Line, now: Line): boolean => early.id === now.id && now.text.startsWith(early.text);

/** Keeps what he liked while it was being written, even when the writer started over without it. */
export function keepEarly(store: Store, pitchId: string, early: readonly Line[]): void {
  const pitch = store.get("pitch", pitchId);
  if (!pitch) return;
  const lost = early.filter((one) => !pitch.data.lines.some((line) => isSameLine(one, line)));
  const lines = pitch.data.lines.map((line) => ({ ...line, kept: line.kept || early.some((one) => isSameLine(one, line)) }));
  store.change("Keep a line", (tx) => tx.patch("pitch", pitchId, { lines: [...lines, ...lost.map((line) => ({ ...line, id: newId(), kept: true }))] }));
}

/**
 * New pitches, one from each writer he set. What he kept nothing from is passed on, and the writers hear about both. With a `run`,
 * the script and the drawings follow by themselves.
 */
export function startWriters(store: Store, projectId: string, run?: string): void {
  const pitches = store.list("pitch", projectId);
  const round = lastRound(pitches);
  const passed = roundOf(pitches, round).filter(({ data }) => data.status === "ready" && !data.lines.some((line) => line.kept));
  if (passed.length > 0) {
    store.change("Ask for another round", (tx) => {
      for (const { id } of passed) tx.patch("pitch", id, { status: "passed" });
    });
  }
  startWork(store, "pitch", projectId, { round: round + 1, writers: [], ...(run && { run }), ideaMark: ideaMark(store.get("project", projectId)?.data.idea) });
}
