import type { ReactNode } from "react";
import { IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Plus } from "../ui/icons";

type PartProps = {
  title: string;
  /** What the plus beside the title does, such as "Add a face". */
  add?: string;
  onAdd?: (beside: HTMLElement) => void;
  /** Another control beside the title, for a part that takes more than one kind of thing. */
  beside?: ReactNode;
  /** Words that go with it, under the title. */
  aside?: ReactNode;
  /** Nothing in it yet, so it takes one line. */
  isEmpty?: boolean;
  children?: ReactNode;
};

/** One part of the sheet: its name at the side, and what it holds. */
export function Part({ title, add, onAdd, beside, aside, isEmpty = false, children }: PartProps) {
  return (
    <section className="sheet-part" data-empty={isEmpty ? "" : undefined} aria-label={title}>
      <header>
        <h2>
          {title}
          {add && <IconButton label={add} icon={<Plus />} onClick={(event) => onAdd?.(event.currentTarget)} />}
          {beside}
        </h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

/** A part with nothing in it: one quiet line that says what goes there, and adds it. */
export const BlankPart = ({ title, words, onAdd }: { title: string; words: string; onAdd: (beside: HTMLElement) => void }) => (
  <Part title={title} isEmpty>
    <BareButton type="button" className="sheet-blank" onClick={(event) => onAdd(event.currentTarget)}>
      {words}
    </BareButton>
  </Part>
);
