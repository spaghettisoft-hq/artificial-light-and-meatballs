import { type AgentAction, type AgentComponent, type AgentStep, createAgent } from "@ui-sdk/core/agent";
import { elementOf } from "@ui-sdk/core/observe";
import { isTyping } from "../ui/keys";
import { pressAs, pressForNothing } from "../ui/pressing";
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
/** What the step under way is about. */
let touched: Element | undefined;
/** A press was allowed, and the page hasn’t heard its click yet. */
let isClickMissing = false;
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

/**
 * What can be used now, by name, with its state. While a sheet is open, that is only what is on the sheet. `hasMore` is
 * for a long page that has more than the SDK lists. On a sheet nobody can say, and the sheet itself names its buttons.
 */
export function captureUiSnapshot(): { controls: AgentComponent[]; hasMore: boolean } {
  const all = running().snapshot();
  const controls = all.filter(({ ref, open, offPage }) => {
    // The notes about closed tabs and long lists have no element, and neither has what left the page.
    const element = elementAt(ref);
    return element !== undefined && offPage !== true && open !== false && whyOutOfReach(element) === undefined;
  });
  return { controls, hasMore: inFront() === document.body && all.some(({ component }) => component === "more") };
}

/** Where a control is, by its `ref`. */
export function elementAt(ref: string): Element | undefined {
  // It has none once it left the page, whatever its type says.
  const element: Element | undefined = elementOf(ref);
  return element?.isConnected ? element : undefined;
}

/** Does one thing for the director, unless it is theirs alone to do. Nothing that costs money can come of it. `words` are what the director said. */
export function executeUiAction(action: AgentStep, words = ""): Promise<UiAnswer> {
  const done = queue.then(() => run(action, words));
  queue = done.catch(() => undefined);
  return done;
}

/** Whether the director is in the middle of words. Splicey's own field keeps the caret after they sent what was in it, and then it is empty. */
export function isDirectorTyping(): boolean {
  const field = document.activeElement;
  if (!isTyping(field)) return false;
  return !(field instanceof HTMLTextAreaElement && field.value === "" && field.closest(".splicey"));
}

async function run(action: AgentStep, words: string): Promise<UiAnswer> {
  refusal = undefined;
  touched = undefined;
  isClickMissing = false;
  // A click from code. The director's own finger may come in between, and has no limit but the price they see.
  const onClick = (event: Event) => {
    if (event.isTrusted) return;
    isClickMissing = false;
    // The last look, at the very button. A price can have come on it since the step was allowed.
    refusal = event.target instanceof Element ? (whyOnlyDirector(event.target) ?? whyOutOfReach(event.target)) : undefined;
    if (refusal === undefined) return pressForNothing(words);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("click", onClick, true);
  try {
    const { ok, error } = await running().act({ steps: [action] });
    if (!ok || refusal !== undefined) return { isDone: false, says: refusal ?? error?.message ?? "That didn’t work." };
    // It went away right after the last look. The SDK pressed it, and nobody heard.
    if (isClickMissing) return { isDone: false, says: NOT_ON_SCREEN };
    // Many fields save when the director leaves them. The caret was never in this one, so only its handlers hear of it.
    // `whyNot` has set it since, which the compiler can't see.
    const field = touched as Element | undefined;
    if (action.action === "setValue" && field instanceof HTMLTextAreaElement && field !== document.activeElement) {
      pressAs({ limit: 0, words }, () => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    }
    return { isDone: true, says: "Done." };
  } finally {
    window.removeEventListener("click", onClick, true);
  }
}

/** The SDK asks this right before each step, with the very button or field it is about to touch. */
function whyNot({ ref, component, action, confirm }: AgentAction): string | undefined {
  if (confirm !== undefined) return onlyDirector(confirm);
  const element = elementAt(ref);
  touched = element;
  isClickMissing = action === "press";
  // It went away since the SDK found it, so nobody can tell what it was.
  if (!element) return NOT_ON_SCREEN;
  const why = whyOnlyDirector(element) ?? whyOutOfReach(element);
  if (why !== undefined) return why;
  if (!isDirectorTyping()) return undefined;
  if (TEXT_FIELDS.includes(component)) return "The director is typing, so no text was changed.";
  return action === "setValue" ? "The director is typing, so nothing was changed." : undefined;
}

const NOT_ON_SCREEN = "That isn’t on the screen.";
const onlyDirector = (what: string): string => `Only the director can do this: ${what}`;

/** What costs or can't be undone, also where the page forgot to say so to the SDK. */
function whyOnlyDirector(element: Element): string | undefined {
  const marked = element.closest("[data-agent-confirm], [data-cost], [data-final]");
  return marked ? onlyDirector(marked.getAttribute("data-agent-confirm") || marked.getAttribute("data-press") || "It costs credits or can’t be undone.") : undefined;
}

/** Splicey is no part of the page they look at. */
const NOT_THERE = ".splicey, .splicey-mark, [inert], [hidden]";

function whyOutOfReach(element: Element): string | undefined {
  if (!inFront().contains(element)) return "That is behind the sheet that is open.";
  if (element.closest(NOT_THERE) || element.checkVisibility?.({ visibilityProperty: true }) === false) return NOT_ON_SCREEN;
  return undefined;
}

function running(): NonNullable<typeof agent> {
  if (!agent) throw new Error("startUiAgent has to run first.");
  return agent;
}
