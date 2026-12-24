import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { mediaUrl } from "../../media";
import { fitCard, renderCard } from "../../player";
import type { CardLook } from "../../player/cards/look";
import { useCardLook, useMeasured } from "../../player/cards/use-look";
import { useEntity, useSelect, useStore } from "../../store";
import type { Desk } from "../desk";
import { shotAt } from "../edit/shots";
import { type CardSection, slotsOf } from "./styles";

/** Holds a place for words that are not there yet. A card leaves out what is blank. */
const BLANK = "​";
const clean = (text: string) => text.replaceAll(BLANK, "").replace(/\s*\n\s*/gu, " ");

/** The card on screen, while there is one. */
function useCardOnStage(desk: Desk): CardSection | undefined {
  const read = () => {
    const section = desk.edit && shotAt(desk.edit, desk.player.frame)?.section;
    return section?.type === "card" ? section : undefined;
  };
  const watch = (notify: () => void) => {
    const stops = [desk.player.onFrame(notify), desk.subscribe(notify)];
    return () => stops.forEach((stop) => stop());
  };
  return useSyncExternalStore(watch, read);
}

/**
 * The same card once more, on top of the one in the film, so it can be typed on. It is the player's
 * own drawing, so the letters under the caret are the letters in the finished file.
 */
export function CardEditor({ desk }: { desk: Desk }) {
  const card = useCardOnStage(desk);
  return card ? <Editor key={card.id} desk={desk} card={card} /> : null;
}

function Editor({ desk, card }: { desk: Desk; card: CardSection }) {
  const store = useStore();
  const host = useRef<HTMLDivElement>(null);
  /** The card as it is drawn. It can be older than the real one while he is in a line. */
  const drawn = useRef<{ look: string; card: CardSection }>(undefined);
  /** A new drawing takes the caret away for a moment. That is not him leaving. */
  const isDrawing = useRef(false);
  const { template, text, background, logoAssetId } = card;
  const slots = slotsOf(template);
  const first = slots[0] ?? "title";
  const isEmpty = !slots.some((slot) => text[slot]?.trim());
  /** The line that is there to be written, though it has no words yet. */
  // A mark alone is a whole card, and the film plays on over it.
  const [adding, setAdding] = useState(isEmpty && !logoAssetId ? first : undefined);
  const [visits, setVisits] = useState(0);
  const worn = useCardLook({ look: useEntity("cut", desk.cut?.id)?.data.look });
  const mark = useEntity("asset", logoAssetId)?.data;
  const measured = useMeasured(mark && mediaUrl(mark.derived.proxy ?? mark.sha256));
  const look = JSON.stringify([template, background, logoAssetId, adding, worn, measured]);
  const words = JSON.stringify(text);
  // Undo may put other words in the line he is in. Nothing else may.
  const asked = `${useSelect((each) => each.replacements(desk.cut?.id ?? "", "sections"))}/${adding}`;
  const heard = useRef(asked);

  const write = (slot: string, value: string) => {
    const { card: seen, look: same } = drawn.current ?? { card, look };
    drawn.current = { look: same, card: { ...seen, text: { ...seen.text, [slot]: value } } };
    desk.type(seen, slot, value);
  };

  const draw = () => {
    const element = host.current;
    if (!element) return;
    const forced = adding ?? (isEmpty ? first : undefined);
    const filled = forced && !text[forced]?.trim() ? { ...text, [forced]: BLANK } : text;
    const urlOf = (id: string | undefined) => {
      const asset = store.get("asset", id)?.data;
      return asset && mediaUrl(asset.derived.proxy ?? asset.sha256);
    };
    const [image, logo] = [urlOf(background), urlOf(logoAssetId)];
    const made = renderCard({ template, text: filled, ...(background && { background }) }, { ...(image && { background: image }), ...(logo && { logo }) }, worn);
    for (const words of made.querySelectorAll<HTMLElement>("[data-slot]")) {
      words.contentEditable = "plaintext-only";
      words.spellcheck = false;
      words.setAttribute("role", "textbox");
      if (words.textContent === BLANK) words.dataset.blank = `${LABELS[words.dataset.slot ?? ""] ?? "Words"}…`;
      words.setAttribute("aria-label", LABELS[words.dataset.slot ?? ""] ?? "Words");
    }
    const slot = lineInHand(element)?.dataset.slot;
    isDrawing.current = true;
    element.replaceChildren(made);
    fitCard(made);
    drawn.current = { look, card };
    if (adding ?? slot) focusEnd(element.querySelector<HTMLElement>(`[data-slot="${adding ?? slot}"]`));
    isDrawing.current = false;
  };

  // A new look is a new drawing. Typing only changes the letters that are already there.
  useLayoutEffect(() => {
    const isAsked = heard.current !== asked;
    heard.current = asked;
    const line = lineInHand(host.current);
    if (line && !isAsked && drawn.current) {
      // Somebody else wrote on this card. The line he is in waits until he leaves it.
      let seen = drawn.current.card;
      for (const other of host.current?.querySelectorAll<HTMLElement>("[data-slot]") ?? []) {
        const slot = other.dataset.slot ?? "";
        const next = text[slot] ?? "";
        if (other === line || !next || seen.text[slot] === next) continue;
        other.textContent = next;
        seen = { ...seen, text: { ...seen.text, [slot]: next } };
      }
      drawn.current = { look: drawn.current.look, card: seen };
      resize(host.current, card, worn);
    } else if (drawn.current?.look !== look || JSON.stringify(drawn.current.card.text) !== words) draw();
  }, [look, words, asked, visits]);

  // Its typefaces came in after it was drawn, so its words get their size again.
  useLayoutEffect(() => resize(host.current, drawn.current?.card ?? card, worn), [worn]);

  return (
    <div
      ref={host}
      className="card-editor"
      onFocus={() => desk.player.pause()}
      onClick={(event) => {
        if (slotOf(event.target)) event.stopPropagation();
      }}
      onDoubleClick={(event) => slotOf(event.target) && event.stopPropagation()}
      onInput={(event) => {
        const slot = slotOf(event.target);
        if (!slot?.dataset.slot) return;
        const value = clean(slot.textContent);
        delete slot.dataset.blank;
        write(slot.dataset.slot, value);
      }}
      onBlur={(event) => {
        if (isDrawing.current || host.current?.contains(event.relatedTarget)) return;
        desk.flush();
        setAdding(undefined);
        setVisits((before) => before + 1);
      }}
      onKeyDown={(event) => {
        const slot = slotOf(event.target)?.dataset.slot;
        if (event.key === "Escape") {
          event.preventDefault();
          (event.target as HTMLElement).blur();
        }
        if (event.key !== "Enter" || !slot || event.nativeEvent.isComposing) return;
        event.preventDefault();
        // Return goes on to the next line, and makes one when there is none. After the last, it is done.
        const next = slots[slots.indexOf(slot) + 1];
        if (!next || !text[slot]?.trim() || event.metaKey) (event.target as HTMLElement).blur();
        else if (text[next]?.trim()) focusEnd(host.current?.querySelector<HTMLElement>(`[data-slot="${next}"]`));
        else setAdding(next);
      }}
    />
  );
}

const LABELS: Record<string, string> = {
  title: "Title", subtitle: "Second line", kicker: "Line above", tagline: "Tagline", link: "Link", name: "Name", role: "Role",
  line: "Line", speaker: "Speaker", action: "Action", body: "Message", button: "Button", app: "App", caption: "Beside the phone",
};

const slotOf = (target: EventTarget | null): HTMLElement | null => (target instanceof HTMLElement ? target.closest<HTMLElement>("[data-slot]") : null);

/** The line that the caret is in. */
const lineInHand = (host: HTMLElement | null): HTMLElement | null => (host?.contains(document.activeElement) ? slotOf(document.activeElement) : null);

/** Long words are set smaller. This is the size the film gives them. */
function resize(host: HTMLElement | null, { template, text }: CardSection, look: CardLook | undefined): void {
  const drawn = renderCard({ template, text }, {}, look);
  for (const words of host?.querySelectorAll<HTMLElement>("[data-slot]") ?? []) {
    const twin = drawn.querySelector<HTMLElement>(`[data-slot="${words.dataset.slot}"]`);
    if (!twin) continue;
    words.className = twin.className;
    if (twin.dataset.fit) words.dataset.fit = twin.dataset.fit;
  }
  const card = host?.querySelector<HTMLElement>(".alm-card");
  if (card) fitCard(card);
}

function focusEnd(element: HTMLElement | null | undefined): void {
  if (!element) return;
  element.focus({ preventScroll: true });
  const selection = getSelection();
  selection?.selectAllChildren(element);
  selection?.collapseToEnd();
}
