import { newId } from "../../protocol";
import type { Command } from "../../shell/commands";
import type { Store } from "../../store";
import type { Desk } from "../desk";
import { insert, insertFile, move, remove, sectionFor, split, swap, trimTo } from "../edit/moves";
import { type Edit, shotAt, shotsOf } from "../edit/shots";

/** What a key or a button does to the shot under the playhead. Each is one step, and plays from two seconds before it. */

const here = (desk: Desk) => {
  const edit = desk.edit;
  const shot = edit && shotAt(edit, desk.player.frame);
  return edit && shot ? { edit, shot, place: shotsOf(edit).findIndex(({ section }) => section.id === shot.section.id) } : null;
};

/** A split changes nothing that can be seen or heard yet, so the film stays where it is. */
export function cutHere(desk: Desk): void {
  const { frame } = desk.player;
  desk.change("Split a shot", (edit) => split(edit, frame));
}

export function takeOut(desk: Desk): void {
  const at = here(desk);
  if (at) desk.change("Take out a shot", (edit) => remove(edit, at.shot.section.id), at.shot.was.at);
}

function trimHere(desk: Desk, side: "head" | "tail"): void {
  const { frame } = desk.player;
  const at = here(desk);
  if (at) desk.change("Trim a shot", (edit) => trimTo(edit, frame, side), side === "tail" ? frame + 1 : at.shot.was.at);
}

function carry(desk: Desk, by: 1 | -1): void {
  const at = here(desk);
  if (!at) return;
  const { id } = at.shot.section;
  desk.change("Move a shot", (edit) => move(edit, id, at.place + by), startOf(move(at.edit, id, at.place + by), id));
}

const startOf = (edit: Edit, id: string): number => shotsOf(edit).find(({ section }) => section.id === id)?.was.at ?? 0;

export function showTake(desk: Desk, store: Store, assetId: string, number: number): void {
  const asset = store.get("asset", assetId)?.data;
  const at = here(desk);
  const shown = at?.shot.section;
  if (!asset || !at || (shown && shown.type !== "card" && shown.assetId === assetId)) return;
  desk.change(`Show take ${number}`, (edit) => swap(edit, at.shot.section.id, assetId, asset, desk.fps), at.shot.was.at);
}

/** An empty card after the shot on screen, with the caret in it. */
export function addTitle(desk: Desk): void {
  const at = here(desk);
  if (!at) return;
  const start = at.shot.was.at + at.shot.was.frames;
  desk.change("Add a title", (edit) => insert(edit, at.place + 1, { id: newId(), type: "card", template: "title", text: { title: "" }, frames: Math.round(2 * desk.fps) }));
  desk.player.pause();
  desk.player.seek(start);
}

/** A file as a new shot. `place` is where it was dropped, and without one it follows the shot on screen. */
export function addFile(desk: Desk, store: Store, assetId: string, place?: number): void {
  const asset = store.get("asset", assetId)?.data;
  const section = asset && sectionFor(assetId, asset, desk.fps);
  const at = here(desk);
  if (!asset || !section || !at) {
    if (asset) store.say(`${asset.name} is not a picture. Sounds go in Listen.`);
    return;
  }
  const index = place ?? at.place + 1;
  const start = shotsOf(at.edit)[index]?.was.at ?? at.edit.sections.reduce((sum, { frames }) => sum + frames, 0);
  desk.change(`Add ${asset.name}`, (edit) => insertFile(edit, index, section, asset), start);
}

const group = "Cutting";

export const shotCommands = (desk: Desk): Command[] => [
  { id: "cut-split", title: "Split the shot here", group, keys: "s", wins: true, words: "cut razor", run: () => cutHere(desk) },
  { id: "cut-remove", title: "Take this shot out", group, keys: ["backspace", "delete"], words: "delete ripple", run: () => takeOut(desk) },
  { id: "cut-head", title: "Start the shot here", group, keys: "[", words: "trim head", run: () => trimHere(desk, "head") },
  { id: "cut-tail", title: "End the shot here", group, keys: "]", words: "trim tail", run: () => trimHere(desk, "tail") },
  { id: "cut-earlier", title: "Move the shot earlier", group, keys: "alt+arrowleft", run: () => carry(desk, -1) },
  { id: "cut-later", title: "Move the shot later", group, keys: "alt+arrowright", run: () => carry(desk, 1) },
  { id: "cut-title", title: "Add a title", group, keys: "t", words: "card text", run: () => addTitle(desk) },
];
