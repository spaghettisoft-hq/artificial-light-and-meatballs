import { useState } from "react";
import { Slate } from "../art";
import { GUEST_PAGE } from "../cut/export/choices";
import type { EntityOf } from "../protocol";
import { RoomLink } from "../shell/NextRoom";
import { useStore } from "../store";
import { Button } from "../ui";
import { does } from "../ui/is";
import { approveCut } from "./actions";

type FinishProps = {
  cut: EntityOf<"cut">;
  /** Nothing is waiting for an answer any more, so this is what comes next. */
  isNext: boolean;
  onApproved: () => void;
  onSoundNote: () => void;
};

/** Yes to the whole cut. Nobody but the director can hear the mix, so it asks him that first, unless he said so with the mix. */
export function Finish({ cut, isNext, onApproved, onSoundNote }: FinishProps) {
  const store = useStore();
  const [asking, setAsking] = useState(false);
  const { name, status, renderAssetId, soundCheck } = cut.data;
  const approve = () => {
    approveCut(store, cut.id);
    onApproved();
  };
  if (status === "approved") {
    return (
      <div className="finish-done">
        <p>
          <Slate size={44} still /> {name} is approved and locked.
        </p>
        <RoomLink room="publish" look="primary">
          Export it
        </RoomLink>
        <RoomLink room="publish" open={GUEST_PAGE}>
          Make a page for guests
        </RoomLink>
      </div>
    );
  }
  // Approving locks it, and then no render could be added any more.
  if (!renderAssetId || status === "rendering") return null;
  if (!asking) {
    return (
      <Button look={isNext ? "primary" : "plain"} onClick={() => (soundCheck ? approve() : setAsking(true))} {...(soundCheck ? does(`Locks ${name} for good`, { isFinal: true }) : does("Asks whether it sounds right, before it is locked"))}>
        Approve {name}
      </Button>
    );
  }
  return (
    <div className="finish-ask" role="group" aria-label="The sound check">
      <p>Does it sound right? No agent can hear a mix. A yes locks {name}.</p>
      <Button
        look="primary"
        autoFocus
        onClick={approve}
        {...does(`Says that it sounds right, and locks ${name} for good`, { isFinal: true })}
      >
        It sounds right
      </Button>
      <Button
        look="quiet"
        onClick={() => {
          setAsking(false);
          onSoundNote();
        }}
      >
        Not yet
      </Button>
    </div>
  );
}
