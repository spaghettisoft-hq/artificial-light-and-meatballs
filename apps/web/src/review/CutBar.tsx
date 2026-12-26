import { useMemo, useRef, useState } from "react";
import type { EntityOf } from "../protocol";
import { moveTo, useSpot } from "../shell/router";
import { useSelect } from "../store";
import { IconButton, MenuList } from "../ui";
import { BareButton } from "../ui/Button";
import { ChevronDown, Columns2, History } from "../ui/icons";

export type View = "notes" | "log" | "compare";

/** Which of the three he looks at. In the address the notes are Review itself. */
export const viewIn = (view: string | undefined): View => (view === "log" || view === "compare" ? view : "notes");
export const setView = (view: View): void => moveTo({ view: view === "notes" ? "review" : view });
export const watch = (cutId: string | undefined): void => moveTo({ cut: cutId, note: undefined });

/** The cuts there are to watch, newest first. One with nothing in it yet is left out. */
export function useCuts(projectId: string): readonly EntityOf<"cut">[] {
  const all = useSelect((store) => store.list("cut", projectId));
  return useMemo(
    () => all.filter(({ data }) => data.sections.length > 0 || data.renderAssetId).sort((a, b) => b.data.number - a.data.number),
    [all],
  );
}

/** Which film he is watching, and the two other ways to look at it. It stands in the head of Edit, where the other lenses have the name of the cut. */
export function ReviewBar({ projectId }: { projectId: string }) {
  const cuts = useCuts(projectId);
  const cutId = useSpot((at) => cuts.find(({ id }) => id === at.cut)?.id);
  const view = useSpot((at) => viewIn(at.view));
  const toggle = (next: View) => setView(view === next ? "notes" : next);
  return (
    <div className="cutbar">
      <CutMenu label="Watch" cuts={cuts} cutId={cutId} onCut={watch} />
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

type CutMenuProps = {
  label: string;
  cuts: readonly EntityOf<"cut">[];
  /** Undefined for the live film. */
  cutId: string | undefined;
  onCut: (cutId: string | undefined) => void;
};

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
