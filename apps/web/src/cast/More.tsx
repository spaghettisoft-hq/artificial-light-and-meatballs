import { type ReactNode, useState } from "react";
import { BareButton } from "../ui/Button";

/** From here on it takes more than five lines beside the pictures. */
const LONG = 190;

/** A long text beside the pictures shows its beginning. A press shows the rest, and so does writing in it. */
export function More({ text, children }: { text: string; children: ReactNode }) {
  const [isOpen, setOpen] = useState(false);
  const isLong = text.length > LONG;
  // The box is always there. If it came with the length, the field would be a new one in the middle of a word he types.
  return (
    <div className="sheet-more" data-open={isOpen || !isLong ? "" : undefined}>
      {children}
      {isLong && (
        <BareButton type="button" aria-expanded={isOpen} onClick={() => setOpen((was) => !was)}>
          {isOpen ? "Less" : "More"}
        </BareButton>
      )}
    </div>
  );
}
