import type { Author } from "../protocol";
import type { LocalOp } from "./changes";

export type Step = {
  changeId: string;
  label: string;
  author: Author;
  mine: boolean;
  /** The change as it was first made, once it has been undone or redone under other ids. */
  origin?: string;
  projects: ReadonlySet<string>;
  /** The live list for a typing burst, so undo always covers the whole burst. */
  ops: LocalOp[];
  /** The studio never took this change, so there is nothing to revert. Its steps are done again as a new one. */
  local?: boolean;
};

const LIMIT = 200;

/**
 * The order things happened in, from the director and from agents. Cmd+Z takes back the latest step he
 * could have seen: his own anywhere, or an agent's in the project on screen.
 */
export class UndoStack {
  private done: Step[] = [];
  private undone: Step[] = [];

  record(step: Step): void {
    if (step.mine) this.undone = [];
    this.done.push(step);
    if (this.done.length > LIMIT) this.done.shift();
  }

  /**
   * `insteadOf` names one of his own steps to take back when the latest is an agent's that collided
   * with it. The collision is what he is looking at, and it is about his words.
   */
  takeUndo(projectId: string | null, insteadOf: (step: Step) => string | null): Step | undefined {
    const index = this.done.findLastIndex((step) => step.mine || (projectId !== null && step.projects.has(projectId)));
    const latest = this.done[index];
    if (!latest) return undefined;
    const other = latest.mine ? null : insteadOf(latest);
    const chosen = other === null ? index : this.done.findLastIndex((step) => step.changeId === other);
    return this.done.splice(chosen < 0 ? index : chosen, 1)[0];
  }

  /** He wrote something new, so there is nothing left to do again. */
  dropRedo(): void {
    this.undone = [];
  }

  /** One step by its change, wherever it is in the order. */
  take(changeId: string): Step | undefined {
    const index = this.done.findLastIndex((step) => step.changeId === changeId || step.origin === changeId);
    return index < 0 ? undefined : this.done.splice(index, 1)[0];
  }

  /** Everything Cmd+Z could take back with this film on screen, the oldest first. */
  within(projectId: string | null): readonly Step[] {
    return this.done.filter((step) => step.mine || (projectId !== null && step.projects.has(projectId)));
  }

  get nextRedo(): Step | undefined {
    return this.undone.at(-1);
  }

  takeRedo(): Step | undefined {
    return this.undone.pop();
  }

  pushUndone(step: Step): void {
    this.undone.push(step);
  }

  /** After a redo, which must not clear the steps still waiting to be redone. */
  pushRedone(step: Step): void {
    this.done.push(step);
  }

  /** A resent change has a new ID. */
  replace(changeId: string, next: { id: string; ops: LocalOp[] }): void {
    const swap = (step: Step) => (step.changeId === changeId ? { ...step, changeId: next.id, ops: next.ops } : step);
    this.done = this.done.map(swap);
    this.undone = this.undone.map(swap);
  }

  /** The change never reached the studio. Undoing it means nothing, but redoing it still brings his words back. */
  detach(changeId: string): void {
    this.done = this.done.filter((step) => step.changeId !== changeId);
    this.undone = this.undone.map((step) => (step.changeId === changeId ? { ...step, local: true } : step));
  }

  /** The studio came back from a backup, and may know none of these changes. Undoing one works it out here. */
  startOver(): void {
    const here = (step: Step): Step => ({ ...step, local: true });
    this.done = this.done.map(here);
    this.undone = this.undone.map(here);
  }

  /** The change can be neither undone nor redone. */
  forget(changeId: string): void {
    this.done = this.done.filter((step) => step.changeId !== changeId);
    this.undone = this.undone.filter((step) => step.changeId !== changeId);
  }
}
