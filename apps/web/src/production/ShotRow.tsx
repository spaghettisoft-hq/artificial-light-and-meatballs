import { memo, useRef } from "react";
import { flushSync } from "react-dom";
import { posterOf } from "../media";
import { useSelect, type useStore } from "../store";
import { beatsOf, type Shot } from "../story/read";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { Columns2, Frame as FrameIcon } from "../ui/icons";
import type { Booking } from "./booking";
import { alternateFor } from "./fallback";
import { isForDrawing } from "./drawing";
import { ModelPicker } from "./ModelPicker";
import { fullName, modelNamed } from "./models/models";
import { PromptField } from "./PromptField";
import { coveredBeats, frameOf, peopleIn, placeOf, shotFrames, shotName, shotTitle, takeInFilm, takesOf, watchable } from "./read";
import { ShotFiles } from "./SentFiles";
import { hasFootage, type Standing, standingOf } from "./standing";
import { TakeRow } from "./TakeRow";
import { Gossip, Threading } from "./Threading";
import { BlockedTake, FailedTake, UnknownTake } from "./Trouble";
import { VoiceLines } from "./VoiceLines";
import { does, is, opens } from "../ui/is";

export type RowActions = {
  open: (shot: Shot) => void;
  compare: (shot: Shot) => void;
  direct: (shot: Shot) => void;
  hold: (takeId: string) => void;
};

type ShotRowProps = { shot: Shot; booking: Booking; isChosen: boolean; isOpen: boolean; actions: RowActions };

/** One shot. Closed it is a line in a list, and open it has everything that decides how it will look. */
export const ShotRow = memo(function ShotRow({ shot, booking, isChosen, isOpen, actions }: ShotRowProps) {
  const box = useRef<HTMLElement>(null);
  const name = useSelect((store) => shotName(store, shot));
  const title = useSelect((store) => shotTitle(store, shot));
  const facts = useSelect((store) => factsOf(store, shot));
  const standing = JSON.parse(useSelect((store) => JSON.stringify(standingOf(store, shot)))) as Standing;
  const other = modelNamed(useSelect((store) => alternateFor(store, shot)?.id));
  const again = () => void booking.shoot([shot.id]);
  const focusWords = () => {
    if (!isOpen) flushSync(() => actions.open(shot));
    box.current?.querySelector<HTMLElement>(".prompt textarea")?.focus();
  };
  return (
    <article ref={box} className="shot-row" data-open={isOpen ? "" : undefined} data-chosen={isChosen ? "" : undefined} data-shot={shot.id} {...is("shot", shot.id)}>
      <div className="shot-line">
        <Picture shot={shot} standing={standing} />
        <label className="shot-choose" data-tip={isChosen ? "Leave this one out" : "Choose this shot"}>
          <input type="checkbox" checked={isChosen} aria-label={`Choose ${name}`} onChange={() => booking.toggle(shot.id)} />
        </label>
        <BareButton type="button" className="shot-open" {...opens(isOpen ? "Folds it" : "Opens it, with its takes and its prompt")} aria-expanded={isOpen} onClick={() => actions.open(shot)}>
          <span className="shot-title">
            <span className="data">{name}</span> {title}
          </span>
          {standing.type === "running" ? (
            <span className="shot-news">
              {standing.message} {!standing.isQueued && <Gossip id={standing.take.id} />}
            </span>
          ) : (
            <span className="shot-facts">{facts}</span>
          )}
        </BareButton>
      </div>
      {standing.type === "failed" && standing.moderation && (
        <BlockedTake provider={standing.take.data.recipe.provider} charged={standing.charged} why={standing.why} alternate={other && fullName(other)} onWords={focusWords} onAlternate={() => other && void booking.requote(shot, other)} />
      )}
      {standing.type === "failed" && !standing.moderation && <FailedTake why={standing.why} onWords={focusWords} onAgain={again} />}
      {standing.type === "unknown" && <UnknownTake key={standing.job.id} job={standing.job} />}
      {isOpen && <OpenShot shot={shot} name={name} booking={booking} actions={actions} isBusy={standing.type === "running"} />}
    </article>
  );
});

/** "2.4 s · Karen · The kitchen · Medium close-up on Karen" */
function factsOf(store: ReturnType<typeof useStore>, shot: Shot): string {
  const fps = store.get("project", shot.projectId)?.data.fps ?? 24;
  const seconds = (shotFrames(store, shot) / fps).toFixed(1).replace(/\.0$/, "");
  const count = watchable(takesOf(store, shot)).filter(({ data }) => !isForDrawing(data)).length;
  const isCompared = takesOf(store, shot).some(({ data }) => data.critic);
  const takes = count > 1 && !shot.data.pickedTakeId ? `${count} takes${isCompared ? "" : " to choose from"}` : "";
  const names = peopleIn(store, shot).map(({ data }) => data.name);
  const scene = store.get("scene", shot.data.sceneId);
  const isLoose = coveredBeats(store, shot).length === 0 && scene !== undefined && beatsOf(store, scene).length > 0;
  if (isLoose) return "Not in the film yet. Choose its lines under Shots on the storyboard.";
  return [`${seconds} s`, takes, ...names, placeOf(store, shot)?.data.name, shot.data.camera].filter(Boolean).join(" · ");
}

/** The best picture of the shot so far, or the projector while a take is being made. */
function Picture({ shot, standing }: { shot: Shot; standing: Standing }) {
  const picture = useSelect((store) => {
    // The frame stays until the take has a picture of its own to show.
    const all = [store.get("asset", takeInFilm(store, shot)?.data.assetId), frameOf(store, shot)];
    return all.map((asset) => asset && posterOf(asset.data)).find(Boolean) ?? null;
  });
  const words = useSelect((store) => (picture ? "" : (coveredBeats(store, shot)[0]?.data.line ?? "")));
  return (
    <span className="shot-picture" data-queued={standing.type === "running" && standing.isQueued ? "" : undefined}>
      {picture ? <img key={picture} src={picture} alt="" draggable={false} /> : <span className="shot-words">{words}</span>}
      {standing.type === "running" && !standing.isQueued && <Threading running={standing} size={82} />}
    </span>
  );
}

type OpenShotProps = { shot: Shot; name: string; booking: Booking; actions: RowActions; isBusy: boolean };

function OpenShot({ shot, name, booking, actions, isBusy }: OpenShotProps) {
  const hasStill = useSelect((store) => frameOf(store, shot) !== undefined && coveredBeats(store, shot).length > 0);
  const count = useSelect((store) => watchable(takesOf(store, shot)).length);
  const isFirst = useSelect((store) => !hasFootage(store, shot));
  return (
    <div className="shot-more">
      <TakeRow shot={shot} onHold={actions.hold} onRegenerate={() => void booking.showPrice([shot.id])} />
      <PromptField shot={shot} name={name} />
      <ShotFiles shot={shot} />
      <VoiceLines shot={shot} booking={booking} />
      <div className="shot-acts">
        <ModelPicker shot={shot} />
        <span>
          {count > 0 && (
            <Button look="quiet" keys="t" icon={<Columns2 />} onClick={() => actions.compare(shot)}>
              Compare
            </Button>
          )}
          {hasStill && (
            <Button look="quiet" keys="d" icon={<FrameIcon />} onClick={() => actions.direct(shot)}>
              Direct
            </Button>
          )}
          {!isBusy && <Button {...does("Sends this shot to be made into a clip. It costs credits", { cost: "unknown" })} onClick={() => void booking.shoot([shot.id])}>{isFirst ? "Shoot this one" : "Another take"}</Button>}
        </span>
      </div>
    </div>
  );
}
