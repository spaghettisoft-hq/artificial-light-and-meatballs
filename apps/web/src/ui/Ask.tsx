import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { type ReactNode, useCallback, useRef, useState } from "react";
import { IconButton } from "./Button";
import { Search, X } from "./icons";
import { type MenuItem, MenuList } from "./Menu";
import { input, writeInto } from "./primitives";

/*
 * What a page shows, as a search and a sentence, such as "Memes for Whistle-Stop". Put both in an
 * element with the class `ask`, and the words in one with the class `ask-words`.
 */

type AskFieldProps = {
  ref: React.RefObject<HTMLInputElement | null>;
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  /** Return or the down arrow goes to the first thing found. */
  onEnter: () => void;
};

export function AskField({ ref, label, placeholder, value, onChange, onEnter }: AskFieldProps) {
  const handle = usePrimitive(input, { value, onValueChange: (next) => writeInto(ref.current, next) });
  const field = usePart(
    handle,
    "input",
    {},
    {
      ref,
      type: "text",
      "aria-label": label,
      placeholder,
      spellCheck: false,
      autoComplete: "off",
      enterKeyHint: "search",
      value,
      onChange: (event) => onChange(event.target.value),
      onKeyDown: (event) => {
        if (event.key === "Enter" || event.key === "ArrowDown") {
          event.preventDefault();
          onEnter();
        } else if (event.key === "Escape") {
          event.preventDefault();
          if (value) onChange("");
          else event.currentTarget.blur();
        }
      },
    },
    "input",
  );
  return (
    <label className="ask-field">
      <Search />
      {field}
      {value && <IconButton label="Clear the search" icon={<X />} onClick={() => onChange("")} />}
    </label>
  );
}

/** One word of the sentence that can be another one. `set` marks a choice of his. */
export function AskWord({ text, mark, set, label, items }: { text: string; mark?: ReactNode; set: boolean; label: string; items: readonly MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="ask-word"
        data-set={set ? "" : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${label}: ${text}`}
        onClick={() => setOpen((was) => !was)}
      >
        {mark}
        {text}
      </button>
      <MenuList open={open} onClose={close} anchor={button} label={label} items={items} />
    </>
  );
}
