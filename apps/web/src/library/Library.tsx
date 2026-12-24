import "./library.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyLibrary } from "../art";
import { carry, fullOf, shapeOf, speaker, useDropTarget } from "../media";
import { fly, leaveFrom, visualRect } from "../motion";
import type { EntityOf } from "../protocol";
import { useCommands } from "../shell/commands";
import { go, pageHref, usePageItem } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { losesSound, useIncoming, useSelect, useStore } from "../store";
import { Button, EmptyState, isTyping, Popover } from "../ui";
import { Upload } from "../ui/icons";
import { Ask } from "./Ask";
import { RightsCard } from "./Details";
import { useFiles } from "./files";
import { LibraryTabs } from "./LibraryTabs";
import { countText, type Rights, setRights } from "./rights";
import { type Filter, NO_FILTER } from "./search";
import { SelectionBar } from "./SelectionBar";
import { useSelection } from "../shell/selection";
import type { TileActions } from "./Tile";
import { Viewer } from "./Viewer";
import { Wall, type WallHandle } from "./Wall";
import type { Step } from "./layout";

const SCROLL = "library";
const STEPS: readonly string[] = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"] satisfies Step[];
const isStep = (key: string): key is Step => STEPS.includes(key);

/** Kept while the app is open, so a visit to another page does not lose a search. */
let lastFilter = NO_FILTER;

/** Every file in the studio, on one wall. */
export default function Library() {
  const store = useStore();
  const open = usePageItem();
  const scroller = useRef<HTMLDivElement>(null);
  const keep = useKeptScroll(SCROLL);
  const field = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const wall = useRef<WallHandle>(null);
  const [filter, setFilter] = useState(lastFilter);
  const [current, setCurrent] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  const anchor = useRef<HTMLElement | null>(null);
  const { found, total, counts, projects } = useFiles(filter, asking ?? open ?? undefined);
  const incoming = useIncoming().filter(({ goal }) => goal.to === "library");
  const arrived = new Set(incoming.map(({ assetId }) => assetId));
  const shown = incoming.length > 0 ? found.filter(({ id }) => !arrived.has(id)) : found;
  const order = useMemo(() => shown.map(({ id }) => id), [shown]);
  const selection = useSelection(order);
  const live = useSelect((each) => each.status === "live");

  const change = (update: Partial<Filter>) => {
    lastFilter = { ...filter, ...update };
    setFilter(lastFilter);
    if (scroller.current) scroller.current.scrollTop = 0;
  };

  const add = (added: readonly File[]) => {
    if (added.length === 0) return;
    const { from } = filter;
    const project = store.get("project", from);
    // Whatever was dropped has to be somewhere he can see.
    change({ ...NO_FILTER, from: project ? from : null });
    const goal = { to: "library" } as const;
    const silent = added.filter((file) => losesSound(file, project?.data));
    const rest = added.filter((file) => !silent.includes(file));
    const projectId = project?.id ?? null;
    if (rest.length > 0) void store.uploads.add(rest, { projectId, silentOnly: false, goal });
    if (silent.length > 0) void store.uploads.add(silent, { projectId, silentOnly: true, goal, mayAsk: true });
  };
  const { over, target } = useDropTarget(({ files: dropped }) => add(dropped), "files");
  usePastedFiles(add);

  const actions = useTileActions({ store, selection, setCurrent, wall, setAsking, anchor });
  const close = () => {
    const from = document.querySelector<HTMLElement>(".viewer .exhibit");
    const rect = from && visualRect(from);
    const asset = store.get("asset", open);
    go(pageHref("library"), { replace: true });
    if (!open) return;
    requestAnimationFrame(() => {
      const picture = wall.current?.reveal(open, true)?.querySelector<HTMLElement>(".tile-picture");
      if (rect && picture && asset) fly(picture, rect, { spring: "settle", scale: true, picture: shapeOf(asset.data) });
    });
  };
  const show = (id: string) => {
    const wasPlaying = speaker.current()?.paused === false;
    speaker.stop();
    go(pageHref("library", id), { replace: true });
    setCurrent(id);
    wall.current?.reveal(id);
    if (wasPlaying) playSound(store.get("asset", id));
  };
  const at = open ? order.indexOf(open) : -1;
  const step = (by: 1 | -1) => {
    const next = order[at < 0 ? 0 : at + by];
    if (next) show(next);
  };
  const decide = (rights: Rights) => {
    if (!open) return;
    // Under a rights filter this one is about to leave, so the next one steps in.
    const next = filter.rights && filter.rights !== rights ? (order[at + 1] ?? order[at - 1]) : open;
    setRights(store, [open], rights);
    if (next === undefined) go(pageHref("library"), { replace: true });
    else if (next !== open) show(next);
  };
  const removeOpen = () => {
    const name = store.get("asset", open)?.data.name;
    const gone = open;
    const next = order[at + 1] ?? order[at - 1];
    if (next) show(next);
    else go(pageHref("library"), { replace: true });
    store.change("Delete file", (tx) => gone && tx.delete(gone));
    store.say(`${name} is deleted.`);
  };

  useCommands([
    { id: "library-search", title: "Search the library", group: "Library", keys: "/", run: () => field.current?.select() },
    {
      id: "library-all",
      title: "Select every file shown",
      group: "Library",
      keys: "mod+a",
      run: () => {
        const typing = document.activeElement;
        // In a field this key means its own words.
        if (isTyping(typing) && (typing instanceof HTMLInputElement || typing instanceof HTMLTextAreaElement)) typing.select();
        else if (!open) selection.add(order);
      },
    },
    { id: "library-add", title: "Add files to the library", group: "Library", words: "upload import", run: () => files.current?.click() },
  ]);
  useEffect(() => () => speaker.stop(), []);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
    const focused = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-tile]")?.dataset.tile : undefined;
    const handled = () => event.preventDefault();
    if (isStep(event.key) && wall.current) {
      handled();
      const next = wall.current.step(focused ?? current, event.key);
      if (!next) return;
      setCurrent(next);
      wall.current.reveal(next, true);
      if (event.shiftKey && focused) {
        if (!selection.ids.has(focused)) selection.toggle(focused);
        selection.toggle(next, true);
      }
    } else if (focused && (event.key === " " || event.key === "Enter")) {
      // The buttons under a picture keep their own meaning.
      if (event.target instanceof Element && !event.target.closest(".tile-picture")) return;
      handled();
      actions.open(focused);
    } else if (focused && event.key === "x") {
      handled();
      selection.toggle(focused);
    } else if (event.key === "Escape" && selection.ids.size > 0) {
      handled();
      selection.clear();
    } else if (/^[1-4]$/.test(event.key) && (selection.ids.size > 0 || focused)) {
      handled();
      const rights = (["cleared", "temp", "unknown", "blocked"] as const)[Number(event.key) - 1];
      if (rights) setRights(store, selection.ids.size > 0 ? [...selection.ids] : [focused ?? ""], rights);
    }
  };

  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      scroller.current = element;
      return keep(element);
    },
    [keep],
  );

  return (
    <div className="library" {...target} data-over={over ? "" : undefined}>
      {/* The wall is the one thing here with keys of its own. They bubble up from whichever tile has focus. */}
      <div className="page library-page" ref={ref} onKeyDown={onKeyDown} inert={open !== null}>
        <LibraryTabs>
          <Button look="quiet" icon={<Upload />} onClick={() => files.current?.click()}>
            Add files
          </Button>
        </LibraryTabs>
        <input
          ref={files}
          type="file"
          multiple
          hidden
          aria-label="Add files"
          onChange={(event) => {
            add([...(event.target.files ?? [])]);
            event.target.value = "";
          }}
        />
        {total === 0 && incoming.length === 0 ? (
          live && (
            <EmptyState
              art={<EmptyLibrary size="100%" />}
              line="Nothing on the shelf but tagliatelle. Drop some footage, a song or a picture anywhere on this page."
              action={<Button onClick={() => files.current?.click()}>Add files</Button>}
            />
          )
        ) : (
          <>
            <div className="library-ask">
              <Ask
                filter={filter}
                onChange={change}
                projects={projects}
                counts={counts}
                field={field}
                onEnter={() => {
                  const [first] = order;
                  if (!first) return;
                  setCurrent(first);
                  wall.current?.reveal(first, true);
                }}
              />
              <p className="library-count">{countText(shown.length)}</p>
            </div>
            {shown.length + incoming.length === 0 ? (
              <Nothing filter={filter} onReset={() => change(NO_FILTER)} />
            ) : (
              <Wall
                incoming={incoming}
                assets={shown}
                selected={selection.ids}
                current={current}
                actions={actions}
                scroller={scroller}
                scrollName={SCROLL}
                handle={wall}
              />
            )}
          </>
        )}
      </div>
      <SelectionBar selection={selection} shown={shown} />
      <Popover open={asking !== null} onClose={useCallback(() => setAsking(null), [])} anchor={anchor} label="Rights" gap={8}>
        {asking && <RightsCard id={asking} />}
      </Popover>
      {open && <Viewer id={open} place={{ at: at + 1, of: order.length }} onStep={step} onClose={close} onRights={decide} onDelete={removeOpen} />}
      <div className="library-drop" aria-hidden="true">
        <p>Drop it anywhere</p>
      </div>
    </div>
  );
}

/** An empty answer. The last unknown file deserves better than "no results". */
function Nothing({ filter, onReset }: { filter: Filter; onReset: () => void }) {
  const done = filter.rights === "unknown" && !filter.query;
  return (
    <EmptyState
      line={done ? "Every file here has an answer. The lawyers can go home." : "Nothing by that name. Someone looked behind the tagliatelle too."}
      action={<Button onClick={onReset}>Show everything</Button>}
    />
  );
}

function playSound(asset: EntityOf<"asset"> | undefined): void {
  const source = asset?.data.media === "audio" ? fullOf(asset.data) : null;
  if (asset && source) speaker.play(asset.id, source);
}

type ActionParts = {
  store: ReturnType<typeof useStore>;
  selection: ReturnType<typeof useSelection>;
  setCurrent: (id: string) => void;
  wall: React.RefObject<WallHandle | null>;
  setAsking: (id: string) => void;
  anchor: React.RefObject<HTMLElement | null>;
};

/** The same functions for as long as the page is open. They read the latest state when they run. */
function useTileActions(parts: ActionParts): TileActions {
  const latest = useRef(parts);
  latest.current = parts;
  return useMemo((): TileActions => {
    const open = (id: string) => {
      const { store, setCurrent, wall } = latest.current;
      const picture = wall.current?.reveal(id)?.querySelector<HTMLElement>(".tile-picture");
      if (picture) leaveFrom(`asset:${id}`, visualRect(picture));
      setCurrent(id);
      go(pageHref("library", id));
      // Opening a sound is asking to hear it.
      if (speaker.current()?.id !== id) playSound(store.get("asset", id));
    };
    return {
      open,
      press: (id, event) => {
        const { selection, store } = latest.current;
        if (event.metaKey || event.ctrlKey || event.shiftKey || selection.ids.size > 0) {
          selection.toggle(id, event.shiftKey);
          return;
        }
        const asset = store.get("asset", id);
        const source = asset?.data.media === "audio" ? fullOf(asset.data) : null;
        if (source) speaker.toggle(id, source);
        else open(id);
      },
      toggle: (id, through) => latest.current.selection.toggle(id, through),
      rights: (id, anchor) => {
        latest.current.anchor.current = anchor;
        latest.current.setAsking(id);
      },
      drag: (id, event) => {
        const { selection, store } = latest.current;
        const ids = selection.ids.has(id) ? [...selection.ids] : [id];
        carry(event.dataTransfer, { kind: "asset", ids }, store.get("asset", id)?.data.name ?? "");
      },
      focus: (id) => latest.current.setCurrent(id),
    };
  }, []);
}

/** A picture on the clipboard goes up like a dropped one. */
function usePastedFiles(add: (files: readonly File[]) => void): void {
  const latest = useRef(add);
  latest.current = add;
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const pasted = [...(event.clipboardData?.files ?? [])];
      if (pasted.length === 0 || isTyping(event.target)) return;
      event.preventDefault();
      latest.current(pasted);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);
}
