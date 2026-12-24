import { useRef, useState } from "react";
import type { EntityOf } from "../protocol";
import { IconButton, MenuList } from "../ui";
import { BareButton } from "../ui/Button";
import { ChevronDown, Columns2, History } from "../ui/icons";

export type View = "notes" | "log" | "compare";

type CutBarProps = {
  cuts: readonly EntityOf<"cut">[];
  /** Undefined for the live film. */
  cutId: string | undefined;
  onCut: (cutId: string | undefined) => void;
  view: View;
  onView: (view: View) => void;
};

/** Which film he is watching, and the two other ways to look at it. */
export function CutBar({ cuts, cutId, onCut, view, onView }: CutBarProps) {
  const toggle = (next: View) => onView(view === next ? "notes" : next);
  return (
    <div className="cutbar">
      <CutMenu label="Watch" cuts={cuts} cutId={cutId} onCut={onCut} />
      <div>
        {cuts.length > 0 && (
          <IconButton label="Compare two cuts" keys="v" pressed={view === "compare"} icon={<Columns2 />} onClick={() => toggle("compare")} />
        )}
        <IconButton label="Every note so far" pressed={view === "log"} icon={<History />} onClick={() => toggle("log")} />
      </div>
    </div>
  );
}

/** What the live film is called wherever a cut could stand. */
export const LIVE = "Storyboard";

export const nameOfCut = (cuts: readonly EntityOf<"cut">[], cutId: string | undefined): string => cuts.find(({ id }) => id === cutId)?.data.name ?? LIVE;

type CutMenuProps = Pick<CutBarProps, "cuts" | "cutId" | "onCut"> & { label: string };

/** Names a cut, and opens a list of the others. */
export function CutMenu({ label, cuts, cutId, onCut }: CutMenuProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const name = nameOfCut(cuts, cutId);
  if (cuts.length === 0) return <p className="cutmenu">{LIVE}</p>;
  return (
    <>
      <BareButton
        ref={button}
        type="button"
        className="cutmenu"
        aria-label={`${label}: ${name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        {name}
        <ChevronDown />
      </BareButton>
      <MenuList
        open={open}
        onClose={() => setOpen(false)}
        anchor={button}
        label={label}
        items={[
          { id: "live", label: LIVE, checked: cutId === undefined, onSelect: () => onCut(undefined) },
          ...cuts.map(({ id, data }) => ({ id, label: data.status === "approved" ? `${data.name}, approved` : data.name, checked: id === cutId, onSelect: () => onCut(id) })),
        ]}
      />
    </>
  );
}
