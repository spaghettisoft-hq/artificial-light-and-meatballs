import { finishRedo, finishUndo } from "../crew/ask";
import { redoneReturn, undoReturn } from "../home/take-back";
import type { Store } from "../store";
import type { Command } from "./commands";

/** Whether what an edit changed is on the page in front of him, so that he sees it change. */
const isInSight = (ids: readonly string[]): boolean =>
  ids.some((id) => document.querySelector(`[data-for="${CSS.escape(id)}"]`) !== null);

const isTyping = ({ label }: { label: string }): boolean => label.startsWith("Edit");

/** Cmd+Z and its opposite. They take back anything, including what the crew did in this project. */
export function undoCommands(store: Store): Command[] {
  const undo = () => {
    if (undoReturn(store)) return;
    const step = store.undo();
    if (step) finishUndo(store, step);
    // His own typing says it for itself, but only where he can see it.
    if (step && (!step.mine || !isTyping(step) || !isInSight(step.ops.map(({ id }) => id)))) {
      store.say(`Undid “${step.label}”${step.mine ? "" : `, by ${step.author.name}`}.`);
    }
  };
  const redo = () => {
    const step = store.redo();
    if (step) finishRedo(store, step);
    if (step) redoneReturn(store, step);
    if (step && (!isTyping(step) || !isInSight(step.ops.map(({ id }) => id)))) store.say(`Did “${step.label}” again.`);
  };
  return [
    { id: "undo", title: "Undo", group: "Editing", keys: "mod+z", run: undo },
    { id: "redo", title: "Redo", group: "Editing", keys: "mod+shift+z", run: redo },
  ];
}
