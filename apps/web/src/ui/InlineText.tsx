import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { textarea, writeInto } from "./primitives";

type InlineTextProps = {
  value: string;
  /**
   * Runs on every keystroke. `base` is the text the person was looking at, so the store can tell
   * when somebody else changed it underneath them.
   */
  onChange: (text: string, base: string) => void;
  /**
   * When this changes, `value` replaces the text even while the caret is in it. Undo and "use this
   * one" are the only reasons to, because the person asked for them in this very field.
   */
  revision?: number;
  /** Names the field for screen readers. */
  label: string;
  placeholder?: string;
  /** Return makes a new line. Without it, Return finishes. */
  multiline?: boolean;
  /** Return finishes, but Shift-Return and a pasted text make new lines, so a script stays a script. */
  keepsBreaks?: boolean;
  readOnly?: boolean;
  autoFocus?: boolean;
  className?: string;
  /** Return in a single line, or Command-Return in a multiline field. */
  onSubmit?: () => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: (event: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  ref?: Ref<HTMLTextAreaElement>;
};

/**
 * Text that edits where it is. It grows with its content, inherits its type from the page and
 * never replaces what is being typed. A new value from outside waits until the field loses focus.
 */
export function InlineText(props: InlineTextProps) {
  const { value, onChange, label, placeholder, multiline = false, keepsBreaks = false, readOnly = false, autoFocus = false } = props;
  const { className = "", revision = 0, onSubmit, onFocus, onBlur, onKeyDown, onPaste, ref } = props;
  const field = useRef<HTMLTextAreaElement>(null);
  // Never the newest value. A browser shows a new default at once in a field nobody has typed in yet,
  // under the caret and all.
  const [first] = useState(value);
  const shown = useRef(value);
  const seen = useRef(revision);
  useImperativeHandle<HTMLTextAreaElement | null, HTMLTextAreaElement | null>(ref, () => field.current, []);

  const show = (text: string) => {
    const element = field.current;
    if (!element || element.value === text) return;
    const caret = caretAfter(element.value, text);
    const focused = document.activeElement === element;
    element.value = text;
    grow(element);
    shown.current = text;
    if (focused) element.setSelectionRange(caret, caret);
  };

  useLayoutEffect(() => {
    const focused = document.activeElement === field.current;
    if (!focused || seen.current !== revision) show(value);
    seen.current = revision;
  });

  const handle = usePrimitive(textarea, { value, readOnly, onValueChange: (text) => writeInto(field.current, text) });
  const area = usePart(
    handle,
    "input",
    {},
    {
      ref: field,
      rows: 1,
      defaultValue: first,
      "aria-label": label,
      placeholder,
      readOnly,
      // The caller asks for this only where typing is the page's one job.
      autoFocus,
      spellCheck: true,
      enterKeyHint: multiline ? "enter" : "done",
      onFocus,
      onInput: (event) => {
        const element = event.currentTarget;
        const text = multiline || keepsBreaks ? element.value : element.value.replace(/\s*\n\s*/g, " ");
        if (text !== element.value) element.value = text;
        const base = shown.current;
        shown.current = text;
        grow(element);
        onChange(text, base);
      },
      onBlur: () => {
        show(value);
        onBlur?.();
      },
      onPaste,
      onKeyDown: (event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          // In a sheet, Escape closes the sheet, and leaving the field first would cost a second press.
          if (event.currentTarget.closest("dialog")) return;
          event.preventDefault();
          event.currentTarget.blur();
        } else if (event.key === "Enter" && !(keepsBreaks && event.shiftKey) && (!multiline || event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          if (onSubmit) onSubmit();
          else event.currentTarget.blur();
        }
      },
    },
    "textarea",
  );

  return (
    <span className={`inline-text ${className}`} data-value={shown.current || placeholder} data-readonly={readOnly ? "" : undefined}>
      {area}
    </span>
  );
}

/** A hidden copy of the text sets the size, so the field grows without measuring anything. */
function grow(element: HTMLTextAreaElement): void {
  if (element.parentElement) element.parentElement.dataset.value = element.value || element.placeholder;
}

/** Puts the caret at the end of what changed, which is where undo should leave it. */
export function caretAfter(before: string, after: string): number {
  const limit = Math.min(before.length, after.length);
  let tail = 0;
  while (tail < limit && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail += 1;
  return after.length - tail;
}
