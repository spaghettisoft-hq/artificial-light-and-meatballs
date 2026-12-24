import { useMemo, useState } from "react";
import { useTyped } from "../artboard/use-typed";
import { type Drop, useDropTarget } from "../media";
import { useShared } from "../motion";
import { useCommands } from "../shell/commands";
import { go, hrefTo } from "../shell/router";
import { inCorner } from "../splicey/ground";
import { useSelect, useStore } from "../store";
import { Button, IconButton } from "../ui";
import { ArrowLeft, Columns2, MessageCircle } from "../ui/icons";
import type { Piece, TextSlot } from "../player/cards/design";
import { Canvas, type Selected } from "./Canvas";
import { ExportButton } from "./Export";
import { Notes } from "./Notes";
import { cropFor } from "./options";
import { NoteLayer, useNoting } from "./noting";
import { SizeStrip } from "./SizeStrip";
import { sizeOf } from "./sizes";
import { Tools } from "./Tools";
import { NAMES } from "./names";
import { useComingPicture, useSwapPicture } from "./use-swap-picture";
import type { Version } from "./version";
import { type Edit, editVersion, type Made, removeSize, shownFor, withWords, wordsNow, writeWords } from "./versions";

type DeskProps = {
  projectId: string;
  made: Made;
  head: Made;
  sizes: readonly Made[];
  /** How many versions there are, for comparing. */
  count: number;
};

/** One version, large. He types on it, pulls it about, and takes the file. */
export function Desk({ projectId, made: { cut, version: saved }, head, sizes, count }: DeskProps) {
  const store = useStore();
  const [selected, select] = useState<Selected>(null);
  const [adding, setAdding] = useState<TextSlot | null>(null);
  /** What a control he is holding does, before he lets go. */
  const [held, hold] = useState<Edit | null>(null);
  /** The strip and the files know it by this one. He stays on his own twin, whatever he is in the middle of. */
  const shown = useSelect((each) => shownFor(each, cut));
  const noting = useNoting(projectId, cut.id);
  const coming = useComingPicture(cut.id);

  const edit = (change: Edit, label: string) => editVersion(store, cut.id, change, label);
  const { draft, type, finish } = useTyped(cut.id, (typed) => writeWords(store, cut.id, typed), (slot, cutId = cut.id) => wordsNow(store, cutId)?.[slot]);
  // Undo may change the line he is in. Nothing else may.
  const asked = String(useSelect((each) => each.replacements(cut.id, "sections")));
  const version = useMemo<Version>(() => {
    const typed = draft ? withWords(draft)(saved) : saved;
    const shown = coming ? withComing(typed, coming.look?.tones) : typed;
    return held ? held(shown) : shown;
  }, [held, saved, draft, coming]);

  const leave = () => {
    finish();
    setAdding(null);
  };
  const remove = (piece: Piece) => {
    finish();
    edit(without(piece), `Take the ${NAMES[piece]} off`);
    select(null);
  };
  const sizeName = sizeOf(saved)?.name ?? "this size";
  const removeThisSize = () => {
    finish();
    removeSize(store, cut, sizeName);
    show(head.cut.id);
  };
  const swap = useSwapPicture(projectId, cut.id);
  const { over, target } = useDropTarget(({ files, carried }: Drop) => (carried?.kind === "asset" && carried.ids[0] ? swap.asset(carried.ids[0]) : swap.files(files)));

  const at = sizes.findIndex((each) => each.cut.id === shown.id);
  const show = (id: string | undefined) => {
    finish();
    go(hrefTo({ cut: id, view: undefined }), { replace: id !== undefined });
  };
  const step = (by: number) => {
    const next = sizes[(at + by + sizes.length) % sizes.length];
    if (next) show(next.cut.id);
  };
  useCommands([
    { id: "picture-back", title: "Back to every version", group: "Picture", keys: "escape", run: () => (noting.isOn ? noting.stop() : selected ? select(null) : show(undefined)) },
    { id: "picture-note", title: "Leave a note", group: "Picture", keys: "n", run: noting.start },
    ...(count > 1 ? [{ id: "picture-compare", title: "Compare two versions", group: "Picture", keys: "v", run: () => compare(head) }] : []),
    ...(sizes.length > 1
      ? [
          { id: "size-back", title: "The size before", group: "Picture", keys: "[", run: () => step(-1) },
          ...(cut.data.versionOf ? [{ id: "size-remove", title: `Remove ${sizeName}`, group: "Picture", words: "delete size", run: removeThisSize }] : []),
          { id: "size-on", title: "The next size", group: "Picture", keys: "]", run: () => step(1) },
        ]
      : []),
  ]);

  const ratio = version.width / version.height;
  return (
    <div className="desk" data-over={over ? "" : undefined} {...target}>
      <div className="desk-stage" onPointerDown={(event) => event.target === event.currentTarget && select(null)}>
        <div className="desk-frame" ref={useShared(`art:${cut.id}`, ratio)} style={{ "--ratio": ratio }}>
          <Canvas
            key={cut.id}
            version={version}
            pictureUrl={coming?.url}
            selected={selected}
            adding={adding}
            asked={asked}
            onSelect={select}
            onWords={type}
            onLeave={leave}
            onPlace={(piece, place, lifted) => edit((now) => ({ ...now, places: { ...lifted, ...now.places, [piece]: place } }), `Move the ${NAMES[piece]}`)}
            onCrop={({ x, y }) => edit((now) => ({ ...now, crop: { ...now.crop, x, y } }), "Move the picture")}
            onRemove={remove}
          />
          <NoteLayer noting={noting} />
        </div>
      </div>
      <SizeStrip head={head} sizes={sizes} currentId={shown.id} onShow={show} />
      <aside className="desk-side" aria-label="What you can change">
        <header>
          <Button look="quiet" className="desk-back" icon={<ArrowLeft />} onClick={() => show(undefined)}>
            {head.cut.data.name}
          </Button>
          <span>
            {count > 1 && <IconButton label="Compare" keys="v" icon={<Columns2 />} onClick={() => compare(head)} />}
            <IconButton label="Leave a note" keys="n" icon={<MessageCircle />} pressed={noting.isOn} onClick={noting.isOn ? noting.stop : noting.start} />
          </span>
        </header>
        <div className="desk-tools">
          <Notes noting={noting} />
          {!noting.isOn && (
            <Tools
              projectId={projectId}
              version={version}
              selected={selected}
              onEdit={(change, label) => {
                finish();
                edit(change, label);
              }}
              onHold={(change) => hold(() => change)}
              onRemove={remove}
              onAdd={(slot) => {
                select(slot);
                setAdding(slot);
              }}
              swap={swap}
              {...(cut.data.versionOf && { size: { name: sizeName, onRemove: removeThisSize } })}
            />
          )}
        </div>
        <footer ref={inCorner}>
          <ExportButton cut={shown} sizes={sizes} beforeFile={finish} />
        </footer>
      </aside>
    </div>
  );
}

const compare = ({ cut }: Made) => go(hrefTo({ cut: cut.id, view: "compare" }));

/** With the picture that is still on its way. It has no id yet, so nothing can save it by mistake. */
const withComing = (version: Version, tones: string | undefined): Version => {
  const picture = { id: "", ...(tones && { tones }) };
  return { ...version, picture, crop: cropFor(picture, version.design, version) };
};

/** Takes a piece off. The others stay where they are. */
const without =
  (piece: Piece): Edit =>
  ({ mark, ...now }) => {
    const { [piece]: _place, ...places } = now.places;
    return piece === "logo" ? { ...now, places } : { ...now, ...(mark && { mark }), places, words: { ...now.words, [piece]: "" } };
  };
