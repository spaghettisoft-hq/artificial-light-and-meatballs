import { Fragment, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { canonicalId, PROVIDERS } from "../protocol/providers";
import { BareButton, IconButton } from "../ui/Button";
import { Plus, X } from "../ui/icons";
import { Popover } from "../ui/Popover";
import { useNow } from "./bits";
import { actingEditorOf, drawerOf, filmerOf, ITEMS, modelsOf, type Now, seatsOf } from "./catalog";
import { Mark } from "./Mark";
import { PICKERS } from "./Pickers";
import { nameOf, stateOf } from "./who";

type Stage = "script" | "rough" | "final";

const STAGE_OF: Readonly<Record<string, Stage>> = { writers: "script", editor: "script", images: "rough", voices: "rough", video: "final" };
const STAGE_NAMES: Readonly<Record<Stage, string>> = { script: "Script", rough: "Rough cut", final: "Final video" };

type Open = { id: string; anchor: HTMLButtonElement };

/**
 * How a film is made, in one paragraph, and every choice in it is a word that opens what can be chosen there. Only what
 * is true today is in it.
 */
export function Film() {
  const now = useNow();
  const [open, setOpen] = useState<Open | null>(null);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const press = useCallback((id: string, button: HTMLButtonElement) => {
    setOpen((was) => {
      if (was?.id === id && was.anchor === button) return null;
      anchor.current = button;
      return { id, anchor: button };
    });
  }, []);
  const close = useCallback(() => {
    setOpen(null);
    // Focus goes back where it came from, unless a press outside took it somewhere else.
    if (document.activeElement === document.body || document.activeElement === null) anchor.current?.focus({ preventScroll: true });
  }, []);
  const troubles = ITEMS.filter(({ section }) => section === "film").flatMap((item) => {
    const trouble = item.trouble(now);
    // An empty choice says so itself.
    return trouble && !/^(Add|Choose) /.test(trouble) ? [{ id: item.id, words: `${STAGE_NAMES[STAGE_OF[item.id] ?? "script"]}: ${trouble.charAt(0).toLowerCase()}${trouble.slice(1)}` }] : [];
  });
  const picker = open ? PICKERS[open.id] : undefined;
  const box = useRef<HTMLDivElement>(null);
  // A choice can take its own word away, such as a writer who leaves. The picker then stays by the next one of its kind.
  useLayoutEffect(() => {
    if (open && !anchor.current?.isConnected) anchor.current = box.current?.querySelector<HTMLButtonElement>(`[data-word="${open.id}"]`) ?? null;
  });
  // A picker starts on what is chosen in it, rather than on its Close button.
  const openId = open?.id;
  useEffect(() => {
    if (openId) box.current?.querySelector<HTMLElement>(".film-picker [data-autofocus]")?.focus({ preventScroll: true });
  }, [openId]);
  return (
    <div className="film" ref={box}>
      <p className="film-words">
        <Paragraph now={now} openId={open?.id} onPress={press} />
      </p>
      {troubles.length > 0 && (
        <ul className="film-trouble">
          {troubles.map(({ id, words }) => (
            <li key={id} className="settings-status" data-tone="attention">
              {words}
            </li>
          ))}
        </ul>
      )}
      {open && picker && (
        <Popover key={open.id} open onClose={close} anchor={anchor} label={picker.title} className="film-picker" side="bottom" align="start" gap={8}>
          <header className="film-picker-head">
            <h2>{picker.title}</h2>
            <IconButton label="Close" icon={<X />} onClick={close} />
          </header>
          {picker.body()}
        </Popover>
      )}
    </div>
  );
}

type ParagraphProps = { now: Now; openId: string | undefined; onPress: (id: string, button: HTMLButtonElement) => void };

function Paragraph({ now, openId, onPress }: ParagraphProps) {
  const word = (id: string, who: string | undefined, children?: ReactNode) => <Word id={id} who={who} isOpen={openId === id} onPress={onPress} now={now}>{children}</Word>;
  const empty = (id: string, words: string) => (
    <Word id={id} isOpen={openId === id} onPress={onPress} now={now} isEmpty>
      {words}
    </Word>
  );
  const seats = seatsOf(now);
  const editor = actingEditorOf(now);
  const drawer = drawerOf(now);
  const filmer = filmerOf(now);
  const writers =
    seats.length === 0
      ? empty("writers", "Add a writer")
      : seats.map((vendor, index) => (
          <Fragment key={vendor}>
            {index > 0 && (index === seats.length - 1 ? " and " : ", ")}
            {word("writers", canonicalId(vendor))}
          </Fragment>
        ));
  const tools = now.tools && modelsOf(now.tools, "tts");
  const voices = !tools ? (
    <>and voices with {word("voices", undefined, "ALM’s own voices")}</>
  ) : tools.isNone || !tools.chosen ? (
    <>and use {word("voices", undefined, "no voices")}</>
  ) : (
    <>and voices with {word("voices", tools.chosen.id, tools.chosen.name)}</>
  );
  return (
    <>
      Develop <b data-stage="script">scripts</b> with <span data-stage="script">{writers}</span> in the writers’ room
      {editor && <>, then have <span data-stage="script">{word("editor", canonicalId(editor))}</span> edit the final script</>}. Make the{" "}
      <b data-stage="rough">rough cut</b>: generate images with <span data-stage="rough">{drawer ? word("images", drawer) : empty("images", "Add an image generator")}</span>{" "}
      <span data-stage="rough">{voices}</span>. You approve every price before the <b data-stage="final">final video</b> is made with{" "}
      <span data-stage="final">{filmer ? word("video", filmer) : empty("video", "Add a video generator")}</span>.
    </>
  );
}

type WordProps = {
  id: string;
  /** Whose mark goes in front, by the id in the registry or the tools catalog. */
  who?: string | undefined;
  isOpen: boolean;
  isEmpty?: boolean;
  now: Now;
  onPress: (id: string, button: HTMLButtonElement) => void;
  children?: ReactNode;
};

/** One choice in the paragraph. It stands at the top of this file, so nothing draws it anew while somebody presses it. */
function Word({ id, who, isOpen, isEmpty, now, onPress, children }: WordProps) {
  const info = who === undefined ? undefined : PROVIDERS.get(who);
  const state = info && stateOf(info, now.heard);
  const name = children ?? (who === undefined ? "" : nameOf(who));
  const isTrouble = isEmpty || (state !== undefined && !state.isAble) || (id === "images" && ITEMS.find((item) => item.id === "images")?.trouble(now) !== undefined);
  return (
    <BareButton
      type="button"
      className={isEmpty ? "word word-empty" : "word"}
      data-word={id}
      data-trouble={isTrouble ? "" : undefined}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      onClick={(event) => onPress(id, event.currentTarget)}
    >
      {isEmpty ? <Plus /> : who !== undefined && <Mark id={who} name={typeof name === "string" ? name : who} size="0.8em" isDim={state ? !state.isAble : false} />}
      <span>{name}</span>
    </BareButton>
  );
}
