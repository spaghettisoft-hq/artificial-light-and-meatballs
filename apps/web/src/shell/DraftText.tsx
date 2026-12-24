import { useEffect, useRef, useState } from "react";
import { InlineText } from "../ui";
import { keep, kept } from "./kept";

type DraftTextProps = {
  /** Names these words on this device, so a crash or a reload brings them back. */
  name: string;
  value: string;
  label: string;
  placeholder?: string;
  readOnly?: boolean;
  /** Runs once with the finished words, and only when they changed. */
  onFinish: (text: string) => void;
  /** Return empties the field for the next one, as when adding to a list. */
  adds?: boolean;
};

/**
 * Text that is one item of a list, such as a note or a claim. A list saves as a whole, so an item goes
 * in when the director leaves it. Every keystroke before that is kept on this device. Plain fields use EditableText.
 */
export function DraftText({ name, value, label, placeholder, readOnly, onFinish, adds = false }: DraftTextProps) {
  const [draft, setDraft] = useState(() => kept(name));
  const field = useRef<HTMLTextAreaElement>(null);
  const finish = () => {
    if (draft === null) return;
    keep(name, null);
    setDraft(null);
    const text = draft.trim();
    if (text !== value.trim() && (text || !adds)) onFinish(text);
  };
  const restored = useRef(finish);
  // Words from before a crash go where they were headed. A half-written new item waits in its field.
  useEffect(() => {
    if (!adds) restored.current();
  }, [adds]);
  return (
    <span className="draft-text" data-own-undo={draft === null ? undefined : ""}>
      <InlineText
        ref={field}
        label={label}
        {...(placeholder !== undefined && { placeholder })}
        {...(readOnly !== undefined && { readOnly })}
        value={draft ?? value}
        onChange={(text) => {
          keep(name, text);
          setDraft(text);
        }}
        onBlur={finish}
        {...(adds && {
          onSubmit: () => {
            finish();
            // It keeps focus, and a focused field never empties itself.
            const element = field.current;
            if (element) {
              element.value = "";
              if (element.parentElement) element.parentElement.dataset.value = placeholder ?? "";
            }
          },
        })}
      />
    </span>
  );
}
