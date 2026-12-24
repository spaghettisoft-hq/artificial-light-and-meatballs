import type { Caret } from "../story/beats";
import { columnAtEdge, offsetAtColumn } from "./caret";

/*
 * A script is many small text fields that read as one page. These find the field above, below or
 * by name. A page, a card and a scene panel each have [data-script], and the caret stays inside it.
 */

export type FieldAt = { kind: "scene" | "beat"; id: string; field: string };

export const regionOf = (element: Element): HTMLElement | null => element.closest<HTMLElement>("[data-script]");

export function fieldAt(element: Element | null): FieldAt | null {
  const { kind, id, field } = element?.closest<HTMLElement>("[data-field]")?.dataset ?? {};
  return id && field && (kind === "scene" || kind === "beat") ? { kind, id, field } : null;
}

const textIn = (box: Element | null) => box?.querySelector<HTMLTextAreaElement>("textarea") ?? null;

export function findField(root: ParentNode, { id, field }: Pick<Caret, "id" | "field">): HTMLTextAreaElement | null {
  return textIn(root.querySelector(`[data-id="${CSS.escape(id)}"][data-field="${field}"]`));
}

export function placeCaret(field: HTMLTextAreaElement, at: number): void {
  field.focus({ preventScroll: true });
  field.setSelectionRange(at, at);
  field.scrollIntoView({ block: "nearest" });
}

export function focusCaret(root: ParentNode, caret: Caret): boolean {
  const field = findField(root, caret);
  if (field) placeCaret(field, caret.at);
  return field !== null;
}

function neighbor(field: HTMLTextAreaElement, by: 1 | -1, skip: (box: HTMLElement) => boolean = () => false): HTMLTextAreaElement | null {
  const boxes = [...(regionOf(field)?.querySelectorAll<HTMLElement>("[data-field]") ?? [])];
  let at = boxes.findIndex((box) => box.contains(field));
  if (at < 0) return null;
  for (at += by; at >= 0 && at < boxes.length; at += by) {
    const box = boxes[at];
    if (box && !skip(box) && box.offsetParent !== null) return textIn(box);
  }
  return null;
}

/** The end of the field before this one. */
export function goBack(field: HTMLTextAreaElement): boolean {
  const target = neighbor(field, -1);
  if (target) placeCaret(target, target.value.length);
  return target !== null;
}

export function goForward(field: HTMLTextAreaElement): boolean {
  const target = neighbor(field, 1);
  if (target) placeCaret(target, 0);
  return target !== null;
}

/** Up or down a line, in the same column. Speakers sit beside their lines, so they are passed over. */
export function goVertical(field: HTMLTextAreaElement, by: 1 | -1): boolean {
  const x = columnAtEdge(field, by < 0 ? "first" : "last");
  if (x === null) return false;
  const target = neighbor(field, by, (box) => box.dataset.field === "speaker");
  if (target) placeCaret(target, offsetAtColumn(target, by < 0 ? "last" : "first", x));
  return target !== null;
}
