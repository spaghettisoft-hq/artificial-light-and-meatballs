import { stopRun } from "../crew/jobs";
import { runNow } from "../production/going";
import { forgetScroll } from "../shell/scroll";
import { go, here, projectHref } from "../shell/router";
import type { Step, Store } from "../store";
import { scenesOf } from "../story/read";
import { type Draft, isSilent, landsOnWall } from "./capture";
import { keepDraft, savedDraft, type SavedDraft } from "./draft";

/*
 * Cmd+Z right after Return is as if Return had never happened: nobody works on the idea, there is no film,
 * and his words are in the box with the caret behind them.
 */

/**
 * All that was in the box. `goes` is what he chose himself and `was` the product ALM
 * came to by itself, because on Home the same words could be for another one. `hasChosen` is that he picked
 * what it will be. `isSwitchOn` is the switch beside a short idea, which a button on the page goes past.
 */
export type Said = Omit<Draft, "product" | "campaign"> & Pick<SavedDraft, "goes" | "was"> & { hasChosen: boolean; isSwitchOn: boolean };

/** `attached` has the files that went along. Each is a step of its own once it is in the studio, under the same id. */
type Return = { what: Said; attached: Set<string>; calledOff: Draft["files"] };

/** What he said for each film he started on this page. Undo goes no further back than the page. */
const returns = new Map<string, Return>();
/** Call it right after the film is made. */
export function rememberSaid(store: Store, projectId: string, what: Said): void {
  returns.set(projectId, { what, attached: new Set(store.uploads.waitingFor(projectId).map(({ id }) => id)), calledOff: [] });
}

/** An idea box on screen. `holds` is whether what is in it now is this and nothing else. */
type Box = { isEmpty: () => boolean; holds: (what: Said) => boolean; put: (what: Said | null) => void };
let boxes: readonly Box[] = [];
/** For the box that opens next. */
let onItsWay: Said | undefined;

export function openForSaid(box: Box): () => void {
  boxes = [...boxes, box];
  if (onItsWay) box.put(onItsWay);
  onItsWay = undefined;
  return () => {
    boxes = boxes.filter((each) => each !== box);
  };
}

/** The film that a step made, or took away. Another name for it is a step of its own. */
const filmIn = (step: Step | undefined, does: "makes" | "takes"): string | undefined =>
  step?.ops.find(({ op, id }) => returns.has(id) && (does === "makes" ? op === "create" || op === "restore" : op === "delete"))?.id;

const isAttached = ({ ops }: Step, attached: ReadonlySet<string>): boolean => ops.length > 0 && ops.every(({ id }) => attached.has(id));
/** The writers sit down by themselves, and sign for their drafts. What he asks the crew for is another matter. */
const isDraft = (store: Store, { mine, ops }: Step): boolean =>
  !mine && ops.length > 0 && ops.every((op) => (op.op === "create" ? op.kind === "pitch" : store.get("pitch", op.id) !== undefined));

/** The last Return with all that came of it by itself, if nothing else happened since. The newest step first. */
function lastReturn(store: Store): { id: string; steps: Step[] } | undefined {
  const { steps } = store;
  const at = steps.findLastIndex((step) => filmIn(step, "makes"));
  const id = filmIn(steps[at], "makes");
  const since = steps.slice(at + 1);
  const attached = id && returns.get(id)?.attached;
  if (!id || !attached || !since.every((step) => isAttached(step, attached) || isDraft(store, step))) return undefined;
  return { id, steps: steps.slice(at).filter((step) => step.mine).reverse() };
}

/**
 * Takes the last Return back, if that is what Cmd+Z is about. The writers' drafts and the files that went
 * along are no reason to press it once for each. What he did since goes first, and so does a script.
 */
export function undoReturn(store: Store): boolean {
  const last = lastReturn(store);
  const gone = last && returns.get(last.id);
  if (!last || !gone) return false;
  const { id, steps } = last;
  const isMade = scenesOf(store, id).length + store.list("cut", id).length > 0;
  const run = runNow(store, id);
  if (run) void stopRun(store, run.id, true);
  const coming = store.uploads.waitingFor(id);
  // One that has its place in the film already is only still being put away, and comes back with its step.
  gone.calledOff = gone.what.files.filter(({ file }) => coming.some(({ id: own, blob }) => blob === file && !store.get("reference", own)));
  for (const upload of coming) store.uploads.cancel(upload.id);
  // On this device before the film goes, so there is no moment without them.
  const isBack = giveBack(gone.what);
  for (const { changeId } of steps) void store.undoChange(changeId);
  // His words say it for themselves, unless more went away than those.
  if (!isBack || isMade) store.say("Took that project back. Cmd+Shift+Z brings it again.");
  const place = here();
  if (place.kind === "project" && place.id === id) {
    forgetScroll("home");
    go("/", { replace: true });
  }
  return true;
}

/** False when he has begun another one, here or in another tab. That stays, and redo has this one. */
function giveBack(what: Said): boolean {
  const box = boxes.at(-1);
  if ((box && !box.isEmpty()) || savedDraft().text.trim() !== "") return false;
  keepDraft(what);
  if (box) box.put(what);
  else onItsWay = what;
  return true;
}

/** After redo brought a film back that he had taken back. Its files come along, and its words aren't for the box any more. */
export function redoneReturn(store: Store, step: Step): void {
  const id = filmIn(step, "takes");
  const back = id && returns.get(id);
  if (!id || !back) return;
  const { what, attached, calledOff } = back;
  while (store.nextRedo && isAttached(store.nextRedo, attached)) store.redo();
  for (const each of calledOff) void store.uploads.attach(id, each.file, isSilent(each, what.type));
  for (const upload of store.uploads.waitingFor(id)) attached.add(upload.id);
  back.calledOff = [];
  // Only where they still are as he got them. What he has written since is another idea.
  const theirs = boxes.filter((box) => box.holds(what));
  if ((boxes.length === 0 || theirs.length > 0) && savedDraft().text === what.text) keepDraft({ text: "" });
  for (const box of theirs) box.put(null);
  onItsWay = undefined;
  if (landsOnWall(what)) go(projectHref(id, {}, "board"));
}
