import { type ReactNode, useLayoutEffect, useSyncExternalStore } from "react";
import { Emitter } from "../emitter";
import type { StripBand, StripMarker } from "../strip/Strip";
import type { StripTool } from "../strip/tool";
import type { GapChange } from "../trim";
import type { ProjectFilm } from "./project-film";

/** What the room beside the film adds to the stage and the strip, which it does not own. */
export type OnStage = {
  /** Takes the place of the stage, such as two cuts side by side. */
  instead?: ReactNode;
  /** Lies on the picture, such as the part a note points at. */
  over?: ReactNode;
  /** Sits under the picture while it fills the screen, where the room is out of sight. */
  dock?: ReactNode;
  /** Replaces dimming the page. */
  onScreening?: () => void;
  onMarker?: (marker: StripMarker) => void;
  /** Scenes to mark on the strip. */
  marked?: ReadonlySet<string>;
  /** Parts of the film where something is being made. */
  bands?: readonly StripBand[];
  /** Takes over pauses, for a film whose pauses are not in the script. */
  onGap?: (change: GapChange) => void;
  /** The room's own hands on the strip. */
  tool?: StripTool;
};

export class StageSlot {
  private readonly changes = new Emitter<void>();
  private value: OnStage = {};

  readonly subscribe = this.changes.on;
  readonly get = (): OnStage => this.value;

  fill(value: OnStage): void {
    this.value = value;
    this.changes.emit();
  }
}

/** Fills the stage's slot for as long as the room is on screen. */
export function useOnStage({ slot }: ProjectFilm, value: OnStage): void {
  useLayoutEffect(() => slot.fill(value), [slot, value]);
  useLayoutEffect(() => () => slot.fill({}), [slot]);
}

export const useStageSlot = ({ slot }: ProjectFilm): OnStage => useSyncExternalStore(slot.subscribe, slot.get);
