import { runNow, withAsked } from "../../production/going";
import type { EntityOf } from "../../protocol";
import { VENDORS, type Vendor } from "../../protocol/settings";
import { same, type Store, useSelect } from "../../store";
import { isScript, type Pitch, roundOf, writersIn } from "../../writers/rounds";

/*
 * What the screen shows while the writers and the editor work. Only this file knows about jobs and pitches.
 * The screen shows less where nothing is known, and never makes something up.
 */

export type Line = {
  id: string;
  speaker?: string;
  text: string;
  action?: string;
  /** The part it is in, by its id. */
  part?: string;
  /** Whose words these are: the seat, or his own, or the editor's. */
  from?: string;
};

export type Seat = {
  id: string;
  vendor: Vendor;
  state: "waiting" | "reading" | "writing" | "done" | "failed";
  why?: string;
  title?: string;
  lines: readonly Line[];
  /** When it was asked for, and how long it took, in milliseconds. */
  since?: number;
  took?: number;
};

/** A scene that is decided while the script is cut, with the ids of its lines. */
export type Cut = { title: string; camera: string; lines: readonly string[]; /** It is there, and still to be gone over once more. */ again?: boolean | undefined };

export type Editor = {
  /** Nobody when it isn't known who it is. */
  vendor?: Vendor;
  /** What it does, in one line. */
  words: string;
  /** Since when it does that. The studio doesn't keep when a job began, only when it last changed. */
  since?: number;
  /** The one version, as far as it is. `of` is how many parts it will have, once that is known. */
  version?: { lines: readonly Line[]; parts: readonly { id: string; name: string }[]; of?: number; isDone: boolean; scenes: readonly Cut[] };
};

export type Hold = {
  /** A new run is a new screen. */
  run: string;
  state: "going" | "waiting" | "stopped" | "failed";
  /** What it waits for, or what went wrong. */
  why?: string;
  seats: readonly Seat[];
  editor?: Editor;
  /** Whoever is new in this film and is being sketched right now, by name. */
  sketched?: readonly string[];
};

/** What a line shows: what is said, or else what happens. */
export const wordsIn = ({ text, action }: Line): string => text || (action ?? "");

/** Ids begin with the time they were made, and what the worker makes for one that he asked has his. */
export function timeIn(id: string): number | undefined {
  return /^[\da-f]{8}-[\da-f]{4}-7/.test(id) ? Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16) : undefined;
}

type Job = EntityOf<"job">;

/** The studio's words for a draft that he stopped. What is in it is still there to read. */
const CUT_SHORT = "Stopped before it was done.";

const lineOf = ({ id, speaker, text, action, part, from }: Pitch["data"]["lines"][number]): Line => ({
  id, text, ...(speaker && { speaker }), ...(action && { action }), ...(part && { part }), ...(from && { from }),
});

/** The editor, and the script as far as it is. Until there is one, only the job's own words are known. */
function editorOf(writing: Job, script: Pitch | undefined): Editor {
  const known = { since: Date.parse(writing.updatedAt), words: writing.data.progress?.message ?? "Making one from all of them" };
  if (!script) return known;
  const { writer, lines, parts = [], outline = [], scenes = [], status } = script.data;
  const vendor = VENDORS.find((one) => one === writer.vendor);
  return {
    ...known,
    ...(vendor && { vendor }),
    version: { lines: lines.map(lineOf), parts: parts.map(({ id, name }) => ({ id, name })), ...(outline.length > 0 && { of: outline.length }), isDone: status === "ready", scenes },
  };
}

function seatOf(vendor: Vendor, pitch: Pitch | undefined, asked: Job | undefined): Seat {
  const since = asked && timeIn(asked.id);
  const known = { vendor, id: pitch?.id ?? vendor, ...(since !== undefined && { since }) };
  if (!pitch) return { ...known, state: asked?.data.status === "running" ? "reading" : "waiting", lines: [] };
  const { status, why, title } = pitch.data;
  const lines = pitch.data.lines.map(lineOf);
  const isCutShort = status === "failed" && why === CUT_SHORT;
  if (status === "failed" && !isCutShort) return { ...known, state: "failed", why, lines };
  if (status === "writing" || isCutShort) return { ...known, state: lines.length > 0 || title ? "writing" : "reading", lines, ...(title && { title }) };
  const took = since === undefined ? undefined : Date.parse(pitch.updatedAt) - since;
  return { ...known, state: "done", title, lines, ...(took !== undefined && took > 0 && { took }) };
}

/** Nothing when nobody writes: before he asked, once there are scenes, and when his own words are the script. */
export function holdIn(store: Store, projectId: string): Hold | undefined {
  const run = runNow(store, projectId);
  if (!run || run.step === "drawings" || run.state === "done") return undefined;
  const jobs = withAsked(store, projectId).list("job", projectId).filter(({ data }) => data.input.run === run.id);
  const [pitching, writing] = ["pitch", "write"].map((type) => jobs.find(({ data }) => data.type === type));
  if (!pitching && writing?.data.input.from !== "drafts") return undefined;
  const all = store.list("pitch", projectId);
  const pitches = roundOf(all, Number((pitching ?? writing)?.data.input.round));
  // One that he stopped before is in the same round. What a job makes has the time of the job in its id.
  const script = writing && all.find((one) => isScript(one) && timeIn(one.id) === timeIn(writing.id));
  const wrote = VENDORS.filter((vendor) => pitches.some(({ data }) => data.writer.vendor === vendor));
  // Whoever is asked has a place from the start. Later it is whoever came.
  const isAsking = pitching !== undefined && ["queued", "running"].includes(pitching.data.status);
  const vendors = isAsking || wrote.length === 0 ? writersIn(store, pitching?.data.input) : wrote;
  const sketched = jobs.flatMap(({ data }) => {
    const who = data.type === "mockup" && data.status === "running" ? store.get("character", String(data.input.characterId))?.data : undefined;
    return who?.stage === "mockup" ? [who.name] : [];
  });
  return {
    run: run.id,
    state: run.state,
    ...(run.why && { why: run.why }),
    seats: vendors.map((vendor) => seatOf(vendor, pitches.find(({ data }) => data.writer.vendor === vendor), pitching)),
    ...(writing && { editor: editorOf(writing, script) }),
    ...(sketched.length > 0 && { sketched: [...new Set(sketched)] }),
  };
}

export const useHold = (projectId: string): Hold | undefined => useSelect((store) => holdIn(store, projectId), same);
