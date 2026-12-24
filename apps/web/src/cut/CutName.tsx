import { useRef, useState } from "react";
import { MenuList } from "../ui";
import { BareButton } from "../ui/Button";
import { Check, ChevronDown } from "../ui/icons";
import type { Cut } from "./edit/shots";
import { headingOf } from "./family/names";

type CutNameProps = { cuts: readonly Cut[]; cut: Cut; onCut: (id: string) => void; onMake: (() => void) | undefined };

/** Which cut is on the table, and the others. */
export function CutName({ cuts, cut, onCut, onMake }: CutNameProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const isApproved = cut.data.status === "approved";
  return (
    <>
      <BareButton
        ref={button}
        type="button"
        className="cut-name"
        aria-haspopup="menu"
        aria-expanded={open}
        onPointerDown={(event) => open && event.preventDefault()}
        onClick={() => setOpen((was) => !was)}
      >
        <span title={cut.data.name}>{headingOf(cut, cuts)}</span>
        <ChevronDown />
        {isApproved && (
          <small title="Approved">
            <Check />
            <span>Approved</span>
          </small>
        )}
      </BareButton>
      <MenuList
        open={open}
        onClose={() => setOpen(false)}
        anchor={button}
        label="Cuts"
        items={[
          ...cuts.map(({ id, data }) => ({
            id,
            label: data.name,
            checked: id === cut.id,
            ...(data.status === "approved" && { detail: "Approved" }),
            onSelect: () => onCut(id),
          })),
          ...(onMake ? [{ id: "make", label: "New cut from the storyboard", divide: true, onSelect: onMake }] : []),
        ]}
      />
    </>
  );
}
