import { type Ref, useCallback, useEffect, useRef } from "react";
import type { EditableKind } from "../protocol";
import { type HeldEdit, type TextField, useEntity, useHeldEdit, useSelect, useStore } from "../store";
import { Button, InlineText } from "../ui";
import { AlsoGoes } from "./AlsoGoes";
import { useClaim } from "./claims";
import { is } from "../ui/is";

type EditableTextProps<K extends EditableKind> = {
  kind: K;
  id: string;
  field: TextField<K>;
  label: string;
  placeholder?: string;
  multiline?: boolean;
  readOnly?: boolean;
  className?: string;
  /** The field itself, for somebody who puts words in it, such as the microphone. */
  fieldRef?: Ref<HTMLTextAreaElement>;
  onKeyDown?: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste?: (event: React.ClipboardEvent<HTMLTextAreaElement>) => void;
  /** Command-Return in a multiline field. */
  onSubmit?: () => void;
  /**
   * Sees new text first, with what he was looking at before it. Return true when it became something
   * else, such as a speaker, and is not to be saved as it is.
   */
  onText?: (text: string, base: string) => boolean;
  /** What else changes with this text, such as who a name belongs to. It is one step with the words. */
  also?: (text: string) => Record<string, unknown>;
  /** Runs just before words are written, and says which entity takes them. For something that makes a new version first. */
  into?: () => string;
  /** Words ALM wrote, shown while he has none of his own here. They become his when he changes them. */
  start?: string;
};

/**
 * One text field of one entity, edited where it is. Every room uses this for the director's words. Typing
 * saves, a pause sends, an agent's edit glows once, and a collision shows both texts to choose from.
 */
export function EditableText<K extends EditableKind>(props: EditableTextProps<K>) {
  const { kind, id, field, label, onText, also, into, start = "", fieldRef, ...rest } = props;
  const store = useStore();
  const entity = useEntity(kind, id);
  const held = useHeldEdit(id, field);
  const revision = useSelect((each) => each.replacements(id, field));
  const box = useRef<HTMLSpanElement>(null);
  const caret = useCaret(id);
  const data: Record<string, unknown> = entity?.data ?? {};
  const own = typeof data[field] === "string" ? data[field] : "";
  const value = own || start;
  useGlow(box, value, entity?.updatedBy.type === "agent");
  useClaim(entity && held ? held.changeId : null);
  if (!entity) return null;

  return (
    <span className="editable" ref={box} data-for={id} {...is("field", id, `${kind}.${field}`)}>
      <InlineText
        {...rest}
        {...(fieldRef && { ref: fieldRef })}
        label={label}
        value={value}
        revision={revision}
        onChange={(text, base) => {
          if (!onText?.(text, base)) store.edit(kind, into?.() ?? id, field, text, !own && base === start ? own : base, also?.(text));
        }}
        onFocus={caret.enter}
        onBlur={caret.leave}
      />
      {held && <Choice held={held} shown={value} />}
    </span>
  );
}

/** Both versions of a text, right under it, until the director picks. */
function Choice({ held, shown }: { held: HeldEdit; shown: string }) {
  const store = useStore();
  const { changeId, field, message, gone, alsoGoes } = held;
  const keep = gone ? "Put it back" : message === undefined ? "Keep mine" : "Try mine again";
  const theirs = typeof field.theirs === "string" ? field.theirs : "";
  // Two tabs can leave two versions. The field shows the newer one, so this one is written out.
  const yours = typeof field.yours === "string" && field.yours !== shown ? field.yours : null;
  return (
    <span className="collision" role="group" aria-label={gone ? "This was deleted" : "Two versions of this text"} ref={showWhole}>
      <span className="collision-why">{gone ? "This was deleted while you were writing in it." : (message ?? "This changed while you were typing.")}</span>
      {yours !== null && (
        <span className="collision-version">
          <span>Yours, from another window</span>
          <q>{yours}</q>
        </span>
      )}
      {!gone && (
        <span className="collision-version">
          {yours !== null && <span>Theirs</span>}
          <q>{theirs}</q>
        </span>
      )}
      <AlsoGoes button={keep} words={alsoGoes} />
      <span>
        <Button onMouseDown={keepFocus} onClick={() => (gone ? void store.bringBack(changeId) : store.resolve(changeId, "yours"))}>
          {keep}
        </Button>
        <Button look="quiet" onMouseDown={keepFocus} onClick={() => store.resolve(changeId, "theirs")}>
          {gone ? "Let it go" : "Use this one"}
        </Button>
      </span>
    </span>
  );
}

/**
 * Leaving the field lets it show newer text, which can be longer and move this button out from under
 * the press before it is a click.
 */
const keepFocus = (event: React.MouseEvent) => event.preventDefault();

/** While the caret is here, the entity stays on screen, whatever anybody does to it. */
function useCaret(id: string): { enter: () => void; leave: () => void } {
  const store = useStore();
  const inside = useRef(false);
  const release = useRef<() => void>(() => undefined);
  const enter = useCallback(() => {
    inside.current = true;
    release.current();
    release.current = store.pin(id);
  }, [store, id]);
  const leave = useCallback(() => {
    inside.current = false;
    store.endBurst();
    release.current();
  }, [store]);
  useEffect(() => {
    // The same field can move on to a new version of its entity while the caret is in it.
    if (inside.current) enter();
    // A field that is taken away gets no blur event.
    return () => {
      store.endBurst();
      release.current();
    };
  }, [store, enter]);
  return { enter, leave };
}

/** A choice half off the screen is easy to miss. */
function showWhole(element: HTMLElement | null): void {
  element?.scrollIntoView({ block: "nearest" });
}

/** Marks a line the crew just changed, once, without moving anything. */
function useGlow(box: React.RefObject<HTMLElement | null>, value: string, byAgent: boolean): void {
  const last = useRef(value);
  useEffect(() => {
    if (last.current === value) return;
    last.current = value;
    if (byAgent) box.current?.animate?.([{ backgroundColor: "var(--alm-accent-primary-soft)" }, {}], { duration: 2400 });
  }, [box, value, byAgent]);
}
