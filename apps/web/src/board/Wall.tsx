import { type ReactNode, useEffect, useRef, useState } from "react";
import { useArrange, useSortable } from "../motion";
import { findField, placeCaret } from "../script/fields";
import { useArrival } from "../script/hooks";
import { openScene } from "../script/open";
import { useScript } from "../script/ui-state";
import { type Command, useCommands } from "../shell/commands";
import { here, moveTo } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { useStore } from "../store";
import { beatsOf, timesOf } from "../story/read";
import { addScene, moveScene, moveScenes } from "../story/scenes";
import { BareButton } from "../ui/Button";
import { Plus } from "../ui/icons";
import { Card } from "./Card";
import { directScene } from "./direct";
import { hasFiles, pictureIn, setFrame } from "./frames";
import type { Selection } from "./selection";

export type Density = "wall" | "outline";

type WallProps = { ids: readonly string[]; density: Density; selection: Selection; isShown: boolean; /** Over the first scenes, and it scrolls with them. */ top?: ReactNode };

const ARROWS = ["arrowleft", "arrowright", "arrowup", "arrowdown"];

const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"];
const DIGITS_MS = 700;

const cardOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>("[data-card]") : null);

/** Every scene, as a wall of frames or a list. Arrow keys walk it, and Option with an arrow moves a card. */
export function Wall({ ids, density, selection, isShown, top }: WallProps) {
  const store = useStore();
  const { projectId } = useScript();
  const wall = useRef<HTMLOListElement>(null);
  const scroll = useKeptScroll(`${projectId}/board/${density}`);
  const [target, setTarget] = useState<string | null>(null);
  const sortable = useSortable({
    ids,
    axis: density === "wall" ? "grid" : "y",
    name: (id) => store.get("scene", id)?.data.title || "Scene",
    onMove: (id, to) => moveScene(store, id, to),
    group: (id) => (selection.has(id) ? ids.filter(selection.has) : [id]),
    onMoveGroup: (moving, to) => moveScenes(store, moving, to),
    onHold: (id) => selection.toggle(id),
  });
  useArrange(wall, density);
  useArrival(wall, { isShown, byCard: true });

  const latest = useRef(ids);
  useEffect(() => {
    latest.current = ids;
  });
  const onOpen = useRef((id: string, event: React.MouseEvent) => {
    if (event.shiftKey) selection.extendTo(id, latest.current);
    else if (event.metaKey || event.ctrlKey || selection.current().size > 0) selection.toggle(id);
    else openScene(id);
  });

  const focusCard = (id: string | undefined) => {
    const card = id && wall.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`);
    if (!card) return;
    card.focus({ preventScroll: true });
    card.scrollIntoView({ block: "nearest" });
  };
  const focused = () => {
    const place = here();
    return cardOf(document.activeElement)?.dataset.card ?? (place.kind === "project" ? place.at.scene : undefined);
  };
  const walk = (key: string, extend: boolean) => {
    const from = focused();
    const next = neighborCard(wall.current, from, key) ?? ids[0];
    if (extend && next) selection.extendTo(next, ids, from ?? null);
    focusCard(next);
  };
  /** Scenes have numbers, so typing one goes there. "1" then "2" quickly is scene 12. */
  const typed = useRef({ number: "", at: 0 });
  const jump = (digit: string) => {
    const now = performance.now();
    const number = now - typed.current.at < DIGITS_MS ? typed.current.number + digit : digit;
    const found = ids[Number(number) - 1] ? number : digit;
    typed.current = { number: found, at: now };
    focusCard(ids[Number(found) - 1]);
  };
  const edit = () => {
    const id = focused();
    const scene = store.get("scene", id);
    const [first] = scene ? beatsOf(store, scene) : [];
    const field = wall.current && scene && findField(wall.current, first ? { id: first.id, field: "line" } : { id: scene.id, field: "title" });
    if (field) placeCaret(field, field.value.length);
  };
  const withFocused = (act: (id: string) => void) => () => {
    const id = focused();
    if (id) act(id);
  };
  const tune = (id: string) => {
    const field = wall.current?.querySelector<HTMLTextAreaElement>(`[data-card="${CSS.escape(id)}"] .card-tune textarea`);
    // An approved scene has no line to write in, and the outline shows none.
    if (field && density === "wall") placeCaret(field, field.value.length);
    else openScene(id);
  };
  const direct = (id: string) => {
    const scene = store.get("scene", id);
    if (scene) directScene(store, scene);
  };
  const commands: Command[] = isShown
      ? [
          { id: "tune", title: "Say what should change", group: "Scenes", keys: ["enter", "n"], words: "note crew fix redraw", run: withFocused(tune) },
          { id: "open-scene", title: "Open scene on the stage", group: "Scenes", keys: "shift+enter", run: withFocused((id) => openScene(id)) },
          { id: "edit-scene", title: "Edit the words", group: "Scenes", keys: "e", run: edit },
          { id: "direct", title: "Direct the camera", group: "Scenes", keys: "d", words: "move framing start end gesture pause", run: withFocused(direct) },
          { id: "choose", title: "Choose scene", group: "Scenes", keys: "x", words: "select", run: withFocused((id) => selection.toggle(id)) },
          { id: "choose-all", title: "Choose every scene", group: "Scenes", keys: "mod+a", whileTyping: false, words: "select all", run: () => selection.set(new Set(ids)) },
          { id: "walk", title: "Walk from card to card", group: "Scenes", keys: ARROWS, keyOnly: true, run: (event) => event && walk(event.key, false) },
          { id: "jump", title: "Go to a scene by its number", group: "Scenes", keys: DIGITS, keyOnly: true, run: (event) => event && jump(event.key) },
        { id: "extend", title: "Choose along the way", group: "Scenes", keys: ARROWS.map((key) => `shift+${key}`), keyOnly: true, run: (event) => event && walk(event.key, true) },
          { id: "choose-none", title: "Choose none", group: "Scenes", keys: "escape", keyOnly: true, run: selection.clear },
        ]
      : [];
  useCommands(commands.map((command) => ({ ...command, wins: true })));

  const take = (id: string | undefined, data: DataTransfer | null): boolean => {
    const scene = store.get("scene", id);
    const file = pictureIn(data);
    if (!scene || !file) return false;
    setFrame(store, scene, file);
    return true;
  };

  return (
    <div
      className="room-scroll"
      ref={scroll}
      onPaste={(event) => {
        if (take(cardOf(event.target)?.dataset.card, event.clipboardData)) event.preventDefault();
      }}
      onDragOver={(event) => {
        if (!hasFiles(event.dataTransfer)) return;
        const card = cardOf(event.target)?.dataset.card;
        setTarget(card ?? null);
        if (card) event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setTarget(null);
      }}
      onDrop={(event) => {
        // Beside a card nobody here has a use for it, and somebody else may.
        if (take(cardOf(event.target)?.dataset.card, event.dataTransfer)) event.preventDefault();
        setTarget(null);
      }}
    >
      {top}
      <ol
        className="scene-wall"
        ref={wall}
        onFocus={(event) => {
          const id = cardOf(event.target)?.dataset.card;
          // A field inside says more exactly where he is.
          if (id && event.target instanceof HTMLElement && event.target.dataset.card) {
            moveTo({ scene: id, beat: undefined, f: timesOf(store, projectId).scenes.get(id)?.at });
          }
        }}
      >
        {ids.map((id, index) => (
          <li key={id} {...sortable.item(id)} data-card={id} data-scene={id} data-script="card" data-target={target === id ? "" : undefined}>
            <Card id={id} number={index + 1} selection={selection} isWhole={density === "outline"} onOpen={onOpen.current} />
          </li>
        ))}
        <li className="wall-add">
          <BareButton
            type="button"
            onClick={() => {
              const { sceneId } = addScene(store, projectId, ids.length);
              requestAnimationFrame(() => {
                const field = wall.current && findField(wall.current, { id: sceneId, field: "title" });
                if (field) placeCaret(field, 0);
              });
            }}
          >
            <Plus />
            New scene
          </BareButton>
        </li>
      </ol>
    </div>
  );
}

/** The card beside, above or below another one, by where they are on screen. */
function neighborCard(wall: HTMLElement | null, from: string | undefined, key: string): string | undefined {
  const cards = [...(wall?.querySelectorAll<HTMLElement>("[data-card]") ?? [])];
  const at = cards.findIndex((card) => card.dataset.card === from);
  const card = cards[at];
  if (!card) return undefined;
  if (key === "ArrowLeft") return cards[Math.max(0, at - 1)]?.dataset.card;
  if (key === "ArrowRight") return cards[Math.min(cards.length - 1, at + 1)]?.dataset.card;
  const step = key === "ArrowUp" ? -1 : 1;
  const columns = cards.filter((each) => each.offsetTop === cards[0]?.offsetTop).length;
  return (cards[at + step * columns] ?? card).dataset.card;
}
