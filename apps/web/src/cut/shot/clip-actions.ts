import type { ReactNode } from "react";
import type { Section } from "../../protocol";
import type { Shot } from "../../story/read";
import type { Desk } from "../desk";

/** The picture under the playhead, for something that works on it. `shot` is what it was made for, when ALM knows. */
export type Clip = { desk: Desk; projectId: string; section: Exclude<Section, { type: "card" }>; shot: Shot | undefined };

/** One more thing to do to a clip, beside "Regenerate clip". It costs nothing. Whatever is paid for goes through a booking. */
export type ClipAction = {
  id: string;
  label: string;
  icon?: ReactNode;
  /** What a press does, in one sentence. */
  does: string;
  /** Whether it can do anything for this clip. Without it, it is there for every one. */
  isFor?: (clip: Clip) => boolean;
  /** It changes the cut through `clip.desk`, so an approved one goes on in a new version and undo takes it back. */
  run: (clip: Clip) => void;
};

/** Everything here stands beside "Regenerate clip". There is nothing yet. Fixes made in code on this machine go here. */
export const extraClipActions: ClipAction[] = [];
