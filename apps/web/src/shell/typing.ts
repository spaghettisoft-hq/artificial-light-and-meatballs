import { caretAfter } from "../ui/InlineText";

/*
 * What he typed in each field, so that Cmd+Z can take it back there. The browser keeps one history for
 * the whole page. In a field he came back to, that history first undoes whatever he typed since,
 * somewhere else, and never says that this field has more.
 */

type Field = HTMLInputElement | HTMLTextAreaElement;
type Typing = {
  now: string;
  past: string[];
  future: string[];
  /** Goes on until he pauses, moves the caret, leaves the field, or does something other than what he was doing. */
  run: { kind: string; caret: number | null; at: number } | null;
};

const PAUSE_MS = 1000;
const MOST = 200;
const typed = new WeakMap<Field, Typing>();
let isReplaying = false;
/** Text from the clipboard that ALM puts in itself. The browser calls it typing. */
let isPasting = false;

const isField = (target: EventTarget | null): target is Field => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
/** Typing, deleting, or anything else, such as a paste. */
const kindOf = (inputType: string): string => /^(insert(Text|CompositionText)|delete)/.exec(inputType)?.[1] ?? inputType;

/** What is known about a field. Text that somebody else put there is where its history starts. */
function read(field: Field): Typing {
  const known = typed.get(field);
  if (known?.now === field.value) return known;
  const fresh: Typing = { now: field.value, past: [], future: [], run: null };
  typed.set(field, fresh);
  return fresh;
}

function record(field: Field, inputType: string): void {
  const typing = typed.get(field);
  if (!typing || typing.now === field.value) return;
  const kind = kindOf(inputType);
  const { run } = typing;
  const goesOn = run?.kind === kind && performance.now() - run.at < PAUSE_MS;
  if (!goesOn) typing.past = [...typing.past, typing.now].slice(-MOST);
  typing.now = field.value;
  typing.future = [];
  typing.run = { kind, caret: field.selectionEnd, at: performance.now() };
}

/** Call once. */
export function rememberTyping(): () => void {
  const before = ({ target }: Event) => {
    if (isReplaying || !isField(target)) return;
    const typing = read(target);
    if (target.selectionStart !== typing.run?.caret || target.selectionEnd !== typing.run.caret) typing.run = null;
  };
  const arrive = ({ target }: Event) => {
    if (isField(target)) read(target).run = null;
  };
  // The field's own handler may tidy the text, so this looks after it.
  const after = (event: Event) => {
    if (!isReplaying && isField(event.target)) record(event.target, isPasting ? "insertFromPaste" : event instanceof InputEvent ? event.inputType : "");
  };
  document.addEventListener("focusin", arrive, true);
  document.addEventListener("beforeinput", before, true);
  document.addEventListener("input", after);
  return () => {
    document.removeEventListener("focusin", arrive, true);
    document.removeEventListener("beforeinput", before, true);
    document.removeEventListener("input", after);
  };
}

/** Puts text where the caret is, for a paste that had to be tidied first. It is a step of its own. False when the browser can't. */
export function pasteText(text: string): boolean {
  if (typeof document.execCommand !== "function") return false;
  isPasting = true;
  try {
    return document.execCommand("insertText", false, text);
  } finally {
    isPasting = false;
  }
}

/** Takes back the last thing he typed in this field, or does it again. False when there is nothing. */
export function stepTyping(field: Field, direction: "back" | "again"): boolean {
  const typing = read(field);
  const [from, to] = direction === "back" ? [typing.past, typing.future] : [typing.future, typing.past];
  const text = from.pop();
  if (text === undefined) return false;
  to.push(typing.now);
  const caret = caretAfter(typing.now, text);
  typing.now = text;
  typing.run = null;
  isReplaying = true;
  try {
    put(field, text);
    field.setSelectionRange(caret, caret);
  } finally {
    isReplaying = false;
  }
  return true;
}

/**
 * Writes over what is in the field as an edit of the browser's own. If a script set the text, WebKit would
 * forget its history and grey out Undo in the Edit menu, and there would be nothing left to choose.
 */
function put(field: Field, text: string): void {
  if (typeof document.execCommand === "function") {
    field.select();
    if (text) document.execCommand("insertText", false, text);
    else document.execCommand("delete");
  }
  if (field.value === text) return;
  const kind = field instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
  // Past React's own setter, so that it hears about the change like any other.
  Object.getOwnPropertyDescriptor(kind.prototype, "value")?.set?.call(field, text);
  field.dispatchEvent(new InputEvent("input", { inputType: "insertText", bubbles: true }));
}
