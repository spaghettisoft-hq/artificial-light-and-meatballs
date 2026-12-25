import { useRef } from "react";
import { posterOf } from "../media";
import { EditableText } from "../shell/EditableText";
import { useSelect, useStore } from "../store";
import type { Shot } from "../story/read";
import { IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Check, Undo2 } from "../ui/icons";
import { composePrompt, withoutRefusals } from "./prompt";
import { type Take, takeInFilm, takesOf } from "./read";
import { clipSource } from "./recipe";
import { pickTake, takeBack } from "./shots";
import { isDrawing, isOldDrawing } from "./drawing";
import { does, is } from "../ui/is";

/** Every take of a shot so far. The one in the film has a tick, and one he turned down says why. */
export function TakeRow({ shot, onHold }: { shot: Shot; onHold: (id: string) => void }) {
  const takes = useSelect((store) => takesOf(store, shot).filter(({ data }) => data.assetId));
  const inFilm = useSelect((store) => takeInFilm(store, shot));
  const isOlder = useSelect((store) => {
    const take = takeInFilm(store, shot);
    if (take && isDrawing(store, take)) return isOldDrawing(store, shot, take);
    const made = take?.data.recipe.prompt;
    return made !== undefined && withoutRefusals(made) !== withoutRefusals(composePrompt(clipSource(store, shot)));
  });
  if (takes.length === 0) return null;
  const turnedDown = takes.filter(({ data }) => data.status === "rejected");
  return (
    <div className="takes">
      <ul aria-label="Takes">
        {takes.map((take) => (
          <li key={take.id}>
            <TakeTile shot={shot} take={take} isInFilm={take.id === inFilm?.id} onHold={onHold} />
          </li>
        ))}
      </ul>
      {isOlder && <p className="take-older">Take {inFilm?.data.number} was made before you changed this shot.</p>}
      {takes.filter(({ data }) => data.critic?.why && data.status !== "rejected").map(({ id, data }) => (
        <p key={id} className="take-critic" data-wrong={data.critic?.isWrong ? "" : undefined}>
          <span className="data">{data.number}</span> {data.critic?.why}
        </p>
      ))}
      {turnedDown.map((take) => (
        <Refusal key={take.id} take={take} />
      ))}
    </div>
  );
}

type TakeTileProps = { shot: Shot; take: Take; isInFilm: boolean; onHold: (id: string) => void };

function TakeTile({ shot, take, isInFilm, onHold }: TakeTileProps) {
  const store = useStore();
  const picture = useSelect((each) => {
    const asset = each.get("asset", take.data.assetId);
    return asset ? posterOf(asset.data) : null;
  });
  const isOut = take.data.status === "rejected";
  const label = isOut ? `Bring back take ${take.data.number}` : `Use take ${take.data.number}`;
  return (
    <BareButton
      type="button"
      className="take-tile"
      {...is("take", take.id)}
      {...does(label)}
      data-in-film={isInFilm ? "" : undefined}
      data-out={isOut ? "" : undefined}
      data-tip={label}
      aria-label={label}
      aria-pressed={isInFilm}
      onPointerEnter={() => onHold(take.id)}
      onClick={() => (isOut ? takeBack(store, take) : pickTake(store, shot, take))}
    >
      {picture && <img src={picture} alt="" draggable={false} />}
      <span className="data">
        {take.data.number}
        {isInFilm && <Check aria-hidden="true" />}
      </span>
    </BareButton>
  );
}

/** Why a take was turned down. The next prompt says to avoid it. */
function Refusal({ take }: { take: Take }) {
  const store = useStore();
  const box = useRef<HTMLDivElement>(null);
  return (
    <div className="refusal" ref={box} data-refusal={take.id}>
      <span className="data">{take.data.number}</span>
      <EditableText kind="take" id={take.id} field="reason" label={`What was wrong with take ${take.data.number}`} placeholder="What was wrong with it? The next one will avoid it." />
      <IconButton label={`Bring back take ${take.data.number}`} icon={<Undo2 />} onClick={() => takeBack(store, take)} />
    </div>
  );
}
