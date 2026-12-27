import "./picker.css";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import { bareName, carry, type Carried, type Drop, posterOf, useDropTarget, Wave } from "../media";
import { onTheList } from "../cast/on-the-list";
import type { DataOf, EntityOf } from "../protocol";
import { score } from "../shell/match";
import { losesSound, type UploadGoal, useSelect, useStore } from "../store";
import { Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { FileText, Search, Upload } from "../ui/icons";
import type { Placement } from "../ui/place";
import { useFiles } from "./files";
import { type Media, NO_FILTER } from "./search";

export type Picked = Carried;
type PickerKind = Carried["kind"];

export type PickerProps = Placement & {
  open: boolean;
  onClose: () => void;
  anchor: React.RefObject<HTMLElement | null>;
  /** What this is for, such as "Add a reference". */
  label: string;
  /** What can be chosen. One tab each, in this order. */
  kinds: readonly PickerKind[];
  media?: Media;
  /** Only this kind of set, such as props. */
  category?: DataOf<"set">["category"];
  /** Which of the files can be used here. The others aren't shown. */
  accepts?: (asset: EntityOf<"asset">) => boolean;
  /** Where a new file goes. Without a project it is the studio's, such as for a kit. */
  projectId: string | null;
  /** Already chosen, so they are marked. */
  chosen?: readonly string[];
  /** Runs for each choice. Call `onClose` in it to choose only one. */
  onPick: (picked: Picked) => void;
  /** Where a new file goes. Without it, a new file joins the library and is picked when it arrives. */
  goal?: UploadGoal;
};

const MOST = 80;
const TAB_NAMES: Record<PickerKind, string> = { asset: "Files", character: "Cast", set: "Sets" };

/**
 * Chooses files, characters or sets, from any room. Search, click or press Return. Drag one out onto
 * anything that takes a drop. Paste or drop a new file and it is added on the way in.
 */
export function Picker(props: PickerProps) {
  const { open, onClose, anchor, label, side, align, gap } = props;
  const place = { ...(side && { side }), ...(align && { align }), ...(gap !== undefined && { gap }) };
  return (
    <Popover open={open} onClose={onClose} anchor={anchor} label={label} className="picker" {...place}>
      <PickerBody {...props} />
    </Popover>
  );
}

function PickerBody({ label, kinds, media, category, accepts, projectId, chosen = [], onPick, goal }: PickerProps) {
  const store = useStore();
  const [kind, setKind] = useState<PickerKind>(kinds[0] ?? "asset");
  const [query, setQuery] = useState("");
  const searched = useDeferredValue(query.trim());
  const choices = useChoices(kind, searched, { media, category, accepts }, projectId);
  const takesFiles = kinds.includes("asset");
  const grid = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);

  const add = (added: readonly File[]) => {
    const project = store.get("project", projectId);
    const pick = (assetId: string) => onPick({ kind: "asset", ids: [assetId] });
    for (const file of added) {
      const silentOnly = losesSound(file, project?.data);
      const where = goal ? { goal } : { goal: { to: "library" } as const, onStored: pick };
      void store.uploads.add([file], { projectId, silentOnly, mayAsk: true, ...where });
    }
  };
  const { over, target } = useDropTarget(({ files: dropped }: Drop) => add(dropped), "files");

  const onKeyDown = (event: React.KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columnsIn(grid.current), ArrowUp: -columnsIn(grid.current) }[event.key];
    const buttons = [...(grid.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = buttons.findIndex((button) => button === document.activeElement);
    const fromField = at < 0;
    if (fromField && event.key === "Enter") {
      event.preventDefault();
      buttons[0]?.click();
    } else if (step !== undefined && (!fromField || event.key === "ArrowDown")) {
      event.preventDefault();
      if (!fromField && at + step < 0) event.currentTarget.querySelector("input")?.focus();
      else buttons[fromField ? 0 : Math.min(buttons.length - 1, at + step)]?.focus();
    }
  };

  return (
    // Keys bubble here from the field and from whichever choice has focus.
    <div
      className="picker-body"
      data-over={over ? "" : undefined}
      {...(takesFiles && target)}
      onKeyDown={onKeyDown}
      onPaste={(event) => {
        const pasted = [...event.clipboardData.files];
        if (pasted.length === 0 || !takesFiles) return;
        event.preventDefault();
        add(pasted);
      }}
    >
      <label className="picker-field">
        <Search />
        <input
          type="text"
          aria-label={`${label}. Search`}
          placeholder={kind === "asset" ? "Find a file" : kind === "character" ? "Find a character" : "Find a set or a prop"}
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {kinds.length > 1 && (
        <div className="picker-tabs" role="group" aria-label="Show">
          {kinds.map((each) => (
            <BareButton key={each} type="button" aria-pressed={each === kind} onClick={() => setKind(each)}>
              {TAB_NAMES[each]}
            </BareButton>
          ))}
        </div>
      )}
      <div className="picker-grid" ref={grid}>
        {choices.map((choice) => (
          <BareButton
            key={choice.id}
            type="button"
            draggable
            aria-pressed={chosen.includes(choice.id)}
            title={choice.name}
            onClick={() => onPick({ kind, ids: [choice.id] })}
            onDragStart={(event) => carry(event.dataTransfer, { kind, ids: [choice.id] }, choice.name)}
          >
            <span className="picker-picture">{choice.picture}</span>
            <span className="picker-name">{bareName(choice.name)}</span>
          </BareButton>
        ))}
        {choices.length === 0 && <p>{searched ? "Nothing by that name." : "Nothing here yet."}</p>}
      </div>
      {takesFiles && (
        <footer>
          <BareButton type="button" onClick={() => files.current?.click()}>
            <Upload />
            Add a new one, or drop or paste it here
          </BareButton>
          <input ref={files} type="file" multiple hidden aria-label="Add new files" onChange={(event) => add([...(event.target.files ?? [])])} />
        </footer>
      )}
    </div>
  );
}

type Choice = { id: string; name: string; picture: React.ReactNode };

type Wanted = { media: Media | undefined; category: string | undefined; accepts: PickerProps["accepts"] };

function useChoices(kind: PickerKind, query: string, { media, category, accepts = () => true }: Wanted, projectId: string | null): Choice[] {
  const filter = useMemo(() => ({ ...NO_FILTER, query, media: media ?? null }), [query, media]);
  const { found } = useFiles(filter);
  const people = useSelect((store) => (kind === "asset" ? [] : (kind === "character" ? onTheList(store) : store.list(kind)).filter((each) => !each.projectId || each.projectId === projectId)));
  const store = useStore();
  const isWanted = (each: (typeof people)[number]) => !category || ("category" in each.data && each.data.category === category);
  if (kind === "asset") return found.filter(accepts).slice(0, MOST).map((asset) => ({ id: asset.id, name: asset.data.name, picture: <AssetPicture asset={asset} /> }));
  return people
    .filter(isWanted)
    .map((each) => ({ each, rank: query ? score(query, each.data.name) : 1 }))
    .filter(({ rank }) => rank > 0)
    .sort((a, b) => b.rank - a.rank || a.each.data.name.localeCompare(b.each.data.name))
    .map(({ each: { id, data } }) => {
      const lead = data.referenceAssetIds.map((ref) => store.get("asset", ref)).find((asset) => asset && posterOf(asset.data));
      return { id, name: data.name || "Unnamed", picture: lead && <AssetPicture asset={lead} /> };
    });
}

function AssetPicture({ asset: { id, data } }: { asset: EntityOf<"asset"> }) {
  const poster = posterOf(data);
  if (poster) return <img src={poster} alt="" loading="lazy" draggable={false} />;
  return data.media === "audio" ? <Wave id={id} peaks={data.derived.peaks} /> : <FileText />;
}

const columnsIn = (grid: HTMLElement | null) => (grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").length : 1);
