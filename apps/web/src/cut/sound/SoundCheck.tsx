import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useStore } from "../../store";
import { Button } from "../../ui";
import { Check } from "../../ui/icons";
import type { Desk } from "../desk";
import type { Cut } from "../edit/shots";
import { Heard } from "./heard";

/** Only the director can say that it sounds right, and only after he has heard it. Any change to the mix asks again. */
export function SoundCheck({ desk, cut }: { desk: Desk; cut: Cut }) {
  const store = useStore();
  const heard = useMemo(() => new Heard(desk.player, () => desk.edit), [desk]);
  useEffect(heard.start, [heard]);
  const share = useSyncExternalStore(heard.subscribe, heard.share);
  const { soundCheck, status } = cut.data;
  if (soundCheck || status === "approved") {
    return (
      <p className="sound-check" data-done="">
        <Check /> You said it sounds right.
      </p>
    );
  }
  return (
    <div className="sound-check">
      <p>{share < 1 ? "No agent can hear a mix. Play it through, and then say if it sounds right." : "You heard all of it. Does it sound right?"}</p>
      {share < 1 ? (
        <progress value={share} max={1} aria-label="How much of this mix you have heard" />
      ) : (
        <Button
          onClick={() => {
            desk.flush();
            store.change("They say the sound is right", (tx) => tx.patch("cut", cut.id, { soundCheck: { at: new Date().toISOString() } }));
          }}
        >
          It sounds right
        </Button>
      )}
    </div>
  );
}
