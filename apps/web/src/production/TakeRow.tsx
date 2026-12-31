import { useRef, useState } from "react";
import { posterOf } from "../media";
import { EditableText } from "../shell/EditableText";
import { useSelect, useStore } from "../store";
import type { Shot } from "../story/read";
import { Button, IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Check, Undo2 } from "../ui/icons";
import { PostFx, type PostFxTarget, stretch } from "./PostFx";
import { composePrompt, linesToSay, promptHead, withoutRefusals, withoutVideoGuardrail } from "./prompt";
import { type Take, takeInFilm, takesOf } from "./read";
import { clipSource, modelFor } from "./recipe";
import { sanitizePrompt } from "./sanitize";
import { pickTake, takeBack } from "./shots";
import { isDrawing, isOldDrawing } from "./drawing";
import { does, is } from "../ui/is";

/** Every take of a shot so far. The one in the film has a tick, and one he turned down says why. */
/** `onRegenerate` asks for the price of another take, and shows it before anything is bought. */
export function TakeRow({ shot, onHold, onRegenerate }: { shot: Shot; onHold: (id: string) => void; onRegenerate: () => void }) {
  const takes = useSelect((store) => takesOf(store, shot).filter(({ data }) => data.assetId));
  const inFilm = useSelect((store) => takeInFilm(store, shot));
  const isOlder = useSelect((store) => {
    const take = takeInFilm(store, shot);
    if (take && isDrawing(store, take)) return isOldDrawing(store, shot, take);
    if (!take) return false;
    // One from before ALM put words another way for a filter has them as they were written.
    const { prompt, provider, lines = [] } = take.data.recipe;
    const source = clipSource(store, shot);
    const currentLines = linesToSay(source).map(({ text }) => text);
    const currentProvider = modelFor(store, shot).model.provider;
    const head = sanitizePrompt(promptHead(source), currentProvider, currentLines).prompt;
    const hasKnownRefusal = takesOf(store, shot).some(({ data }) => Boolean(data.reason?.trim()));
    const current = withoutVideoGuardrail(sanitizePrompt(composePrompt({ ...source, refused: [] }), currentProvider, currentLines).prompt, head);
    const stored = withoutVideoGuardrail(withoutRefusals(sanitizePrompt(prompt, provider, lines.map(({ text }) => text)).prompt, head, hasKnownRefusal), head);
    return stored !== current;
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
        <Verdict key={id} take={{ id, data }} onRegenerate={onRegenerate} />
      ))}
      {turnedDown.map((take) => (
        <Refusal key={take.id} take={take} />
      ))}
    </div>
  );
}

/** What the critic made of a take, and what would put it right. Nothing here changes the take. */
function Verdict({ take: { id, data }, onRegenerate }: { take: Pick<Take, "id" | "data">; onRegenerate: () => void }) {
  const [target, setTarget] = useState<PostFxTarget>();
  const fps = useSelect((store) => store.get("asset", data.assetId)?.data.fps ?? 24);
  // Everybody who makes clips is outside, and a private film stays here.
  const isPrivate = useSelect((store) => store.get("project", store.get("take", id)?.projectId)?.data.workspace === "private");
  const { why, isWrong, fix, fixNote, frames } = data.critic ?? {};
  const { assetId } = data;
  const note = fixNote && fixNote !== why ? fixNote : undefined;
  return (
    <div className="take-critic" data-wrong={isWrong ? "" : undefined}>
      <p>
        <span className="data">{data.number}</span> {why}
        {!note && frames && <> <span className="data">{stretch(frames, fps)}</span></>}
      </p>
      {note && (
        <p>
          {note} {frames && <span className="data">{stretch(frames, fps)}</span>}
        </p>
      )}
      {fix && (
        <span className="take-fixes">
          {fix === "postfx" && assetId && (
            <Button {...does("Opens the effects that fix this take on this computer, for nothing. The take itself stays as it is")} onClick={() => setTarget({ takeId: id, assetId, note: fixNote ?? why ?? "", frames })}>
              Fix locally with GPU Post-FX ($0)
            </Button>
          )}
          {!isPrivate && (
            <Button look={fix === "postfx" ? "quiet" : "plain"} {...does("Asks for the price of another take and shows it. Nothing is bought until the director approves that")} onClick={onRegenerate}>
              Regenerate take
            </Button>
          )}
        </span>
      )}
      {target && <PostFx target={target} onClose={() => setTarget(undefined)} onAskPaid={isPrivate ? undefined : onRegenerate} />}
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
