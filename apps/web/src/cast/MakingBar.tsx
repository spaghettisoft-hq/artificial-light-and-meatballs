import { useState } from "react";
import type { EntityOf } from "../protocol";
import { useSelect, useStore } from "../store";
import { keepLocal, readLocal } from "../store/local";
import { Button } from "../ui";
import { useInLook, useLookId, useMakingHere } from "./in-look";
import { frontOf, type Making, makeWhole, missingIn, toApprove, tryAgain } from "./making";
import { approve } from "./sheet";
import { does } from "../ui/is";

type Of = { character: EntityOf<"character"> };

const LEFT = "alm.cast.left";

/** What there is to say about this sheet: what is being made, what waits for his yes, or one picture that didn't come and that he hasn't let go of. */
export function useNews({ data }: EntityOf<"character">, making: Making): { hasNews: boolean; stuck: Making["stuck"]; leave: () => void } {
  const waiting = useSelect((each) => toApprove(each, data).length);
  const [left, setLeft] = useState(() => readLocal(LEFT));
  const stuck = making.stuck?.jobId === left ? undefined : making.stuck;
  const leave = () => {
    if (!stuck) return;
    keepLocal(LEFT, stuck.jobId);
    setLeft(stuck.jobId);
  };
  return { hasNews: making.isWhole || making.isFront || waiting > 0 || stuck !== undefined, stuck, leave };
}

/** What ALM is doing for this sheet, and then the one press that says yes to all of it. */
export function MakingBar({ character, stuck, onLeave }: Of & { stuck: Making["stuck"]; onLeave: () => void }) {
  const { id, data } = character;
  const store = useStore();
  const inLook = useInLook(id);
  const making = useMakingHere();
  const waiting = useSelect((each) => toApprove(each, data).length);
  const approveAll = () => {
    const all = new Map(toApprove(store, data).map(({ place, assetId }) => [place.id, assetId]));
    const sheet = (data.sheet ?? []).map((place) => {
      const assetId = all.get(place.id);
      return assetId ? approve(place, assetId) : place;
    });
    store.change("Approve the sheet", (tx) => tx.patch("character", id, inLook({ sheet })));
  };
  const isBusy = making.isWhole || making.isFront;
  if (stuck && !isBusy) {
    return (
      <section className="sheet-making" aria-label="What ALM is making">
        <p role="alert">{making.failed}</p>
        <Button look="primary" onClick={() => tryAgain(store, character, stuck.input)}>Try again</Button>
        <Button onClick={onLeave}>Leave it</Button>
      </section>
    );
  }
  return (
    <section className="sheet-making" aria-label="What ALM is making" data-busy={isBusy ? "" : undefined}>
      <p role="status">{isBusy ? making.says : `${waiting === 1 ? "One new picture" : `${waiting} new pictures`}. Press one to say what’s off.`}</p>
      {waiting > 0 && !isBusy && (
        <Button look="primary" onClick={approveAll} {...does(waiting === 1 ? "Says yes to the new picture" : `Says yes to the ${waiting} new pictures`)}>
          {waiting === 1 ? "Approve it" : "Approve all"}
        </Button>
      )}
    </section>
  );
}

/** Offers to draw what a sheet doesn't have yet, from the front he approved. */
export function DrawTheRest({ character }: Of) {
  const store = useStore();
  const lookId = useLookId();
  const making = useMakingHere();
  const { data } = character;
  const missing = useSelect((each) => missingIn(each, data).length);
  // One picture that didn't come is in the bar below.
  const failed = making.stuck ? "" : making.failed;
  if (!frontOf(data) || missing === 0 || making.isWhole || data.likeness === "blocked") return null;
  const isBare = missing > 6;
  return (
    <div className="turnaround-start">
      <p role={failed ? "alert" : undefined}>{failed || (isBare ? "ALM can make the rest from this one: every side, the faces, who they are and how they talk." : "ALM can draw what is missing from the front view.")}</p>
      <Button look={isBare ? "primary" : "plain"} onClick={() => makeWhole(store, character, lookId)}>
        {isBare ? `Make ${data.name || "them"} whole` : "Draw what is missing"}
      </Button>
    </div>
  );
}
