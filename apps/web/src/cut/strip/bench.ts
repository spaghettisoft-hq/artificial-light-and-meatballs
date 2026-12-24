import type { FilmPlayer } from "../../player";
import type { AssetOf } from "../edit/moves";
import type { Edit } from "../edit/shots";

/**
 * What a hand does, as something that can be done again. Somebody else may change the cut while he
 * holds a shot, so the cut he started from is never what gets saved.
 */
export type Making = (edit: Edit) => Edit;

/** What the hands on the strip work on. */
export type Bench = {
  readonly player: FilmPlayer;
  /** The cut as it is now. Undefined while there is none. */
  readonly edit: Edit | undefined;
  readonly fps: number;
  readonly assetOf: AssetOf;
  /** Shows an edit without saving it. `held` is the cut as it was when he took hold. Null goes back to what is saved. */
  preview: (make: Making | null, held?: Edit) => void;
  /** Does it to the cut as it is now, as one step, and plays it from two seconds before `replay`. */
  commit: (label: string, make: Making, replay?: number) => void;
};
