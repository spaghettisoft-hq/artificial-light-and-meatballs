import { type RefObject, useEffect, useRef } from "react";
import { useDropTarget } from "../media";
import { newId } from "../protocol";
import type { Store } from "../store";
import { dropPicture, noteOn, openOf, putPicture } from "./keep";
import { clock } from "./note";

/** More would only take each other's place in the drawing. */
export const MOST_PICTURES = 3;

/** Puts pictures with what he says about this one. They are on the card at once, and go to the studio meanwhile. */
export function addPictures(store: Store, about: string, files: readonly File[]): void {
  const pictures = files.filter(({ type }) => type.startsWith("image/"));
  if (pictures.length < files.length) store.say("Only a picture can go with what you say here.");
  const room = MOST_PICTURES - (openOf(noteOn(about)).pictures?.length ?? 0);
  if (pictures.length > room) store.say(`${MOST_PICTURES} pictures are as many as can go along. Take one off to add another.`);
  for (const file of pictures.slice(0, Math.max(0, room))) {
    const id = newId();
    // It belongs to no film. Whoever he shows may be in the next one too.
    void store.uploads.add([file], { projectId: null, silentOnly: false, goal: { to: "note", about, id } });
    putPicture(about, { id, at: clock() });
  }
}

/** He doesn't want this one after all. */
export function takeOff(store: Store, about: string, id: string): void {
  dropPicture(about, id);
  store.uploads.clear({ to: "note", about, id });
}

/** One from before this page opened that nobody is sending any more. The file went with the browser. */
export function dropLost(store: Store, about: string): void {
  const coming = store.uploads.incoming();
  for (const { id, at, assetId } of noteOn(about).pictures ?? [])
    if (!assetId && at < performance.timeOrigin && !coming.some(({ goal }) => goal.to === "note" && goal.id === id)) dropPicture(about, id, "Your picture didn’t get here. Put it here again.");
}

/** Pasted or dropped on this card, a picture goes with what he says. Spread `target` on the card. */
export function usePictures(store: Store, about: string, card: RefObject<HTMLElement | null>) {
  usePaste(card, (files) => addPictures(store, about, files));
  const { over, target } = useDropTarget(({ files }) => addPictures(store, about, files), "files");
  return { ...target, "data-over": over ? "" : undefined };
}

const isField = (target: EventTarget | null): target is HTMLElement => target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement || (target instanceof HTMLElement && target.isContentEditable);

/** While this card is up, a pasted picture goes to it, wherever the caret is in it. Text he pastes into a text stays text. */
function usePaste(card: RefObject<HTMLElement | null>, onPictures: (files: File[]) => void): void {
  const latest = useRef(onPictures);
  useEffect(() => {
    latest.current = onPictures;
  });
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      const files = [...(event.clipboardData?.files ?? [])].filter(({ type }) => type.startsWith("image/"));
      if (files.length === 0 || event.defaultPrevented) return;
      if (isField(event.target)) {
        // A search or a dialog over the card has its own use for it.
        if (!card.current?.contains(event.target)) return;
        // A file from the Finder brings its name as text.
        const text = event.clipboardData?.getData("text/plain").trim() ?? "";
        if (text && !files.some(({ name }) => text.includes(name))) return;
      }
      event.preventDefault();
      latest.current(files);
    };
    document.addEventListener("paste", paste);
    return () => document.removeEventListener("paste", paste);
  }, [card]);
}
