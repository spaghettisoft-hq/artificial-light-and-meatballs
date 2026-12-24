import { type AgentAction, type AgentComponent, type AgentStep, createAgent } from "@ui-sdk/core/agent";
import { elementOf } from "@ui-sdk/core/observe";
import { isTyping } from "../ui/keys";
import { pressForNothing } from "../ui/pressing";
import { inFront } from "./front";

/*
 * The controls on the page, for an agent of ALM's own. It is never handed to the browser's agent with
 * `registerTools`, because nobody here decides what that one is told to do.
 */

export type UiAnswer = { isDone: boolean; says: string };

const TEXT_FIELDS = ["input", "textarea"];

let agent: ReturnType<typeof createAgent> | undefined;
/** Why the step under way was refused. */
let refusal: string | undefined;
/** One thing at a time, like Splicey's hands. */
let queue: Promise<unknown> = Promise.resolve();

/** Starts listening for controls. Call it before React renders, so it hears each one as it is made. */
export function startUiAgent(): void {
  agent ??= createAgent({
    allow: (step) => {
      refusal = whyNot(step);
      return refusal === undefined;
    },
  });
}

/** What can be used now, by name, with its state. While a sheet is open, that is only what is on the sheet. */
export function captureUiSnapshot(): AgentComponent[] {
  return running()
    .snapshot()
    .filter(({ ref }) => !isBehind(ref));
}

/** Does one thing for the director, unless it is theirs alone to do. Nothing that costs money can come of it. */
export function executeUiAction(action: AgentStep): Promise<UiAnswer> {
  const done = queue.then(() => run(action));
  queue = done.catch(() => undefined);
  return done;
}

async function run(action: AgentStep): Promise<UiAnswer> {
  refusal = undefined;
  // A click from code. The director's own finger may come in between, and has no limit but the price they see.
  const onClick = (event: Event) => {
    if (!event.isTrusted) pressForNothing();
  };
  window.addEventListener("click", onClick, true);
  try {
    const { ok, error } = await running().act({ steps: [action] });
    return ok ? { isDone: true, says: "Done." } : { isDone: false, says: refusal ?? error?.message ?? "That didn’t work." };
  } finally {
    window.removeEventListener("click", onClick, true);
  }
}

/** The SDK asks this right before each step, with the very button or field it is about to touch. */
function whyNot({ ref, component, confirm }: AgentAction): string | undefined {
  if (confirm !== undefined) return `Only the director can do this: ${confirm}`;
  if (isBehind(ref)) return "That is behind the sheet that is open.";
  if (TEXT_FIELDS.includes(component) && isTyping(document.activeElement)) return "The director is typing, so no text was changed.";
  return undefined;
}

function isBehind(ref: string): boolean {
  // It has none once it left the page.
  const element: HTMLElement | undefined = elementOf(ref);
  return element !== undefined && !inFront().contains(element);
}

function running(): NonNullable<typeof agent> {
  if (!agent) throw new Error("startUiAgent has to run first.");
  return agent;
}
