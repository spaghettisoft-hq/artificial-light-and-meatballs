import { does } from "../ui/is";
import "../production/production.css";
import { useCallback, useMemo, useRef, useState } from "react";
import { ApproveDialog } from "../production/ApproveDialog";
import { bookingFor, useBooking } from "../production/booking";
import { resume } from "../production/PriceBar";
import { pickTake } from "../production/shots";
import { stoppers, whyStopped } from "../production/standing";
import { Gossip, Threading } from "../production/Threading";
import { Trouble, UnknownTake } from "../production/Trouble";
import { useSelect, useStore } from "../store";
import { Button, InlineText, Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { Plus } from "../ui/icons";
import { pictureUrlOf } from "./Artwork";
import { askForPicture, makingIn } from "./new-picture";
import type { Size } from "./sizes";

const PURPOSE = { title: "Make a new picture", basis: "Asked for in the picture room", reason: "A new picture" };

/** The one card that spends, for this project. It is the same one as in Production. */
export function PictureApproval({ projectId }: { projectId: string }) {
  const booking = bookingFor(useStore(), projectId);
  return <ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => undefined} purpose={PURPOSE} />;
}

const keyOf = (projectId: string): string => `alm.picture.${projectId}`;

function kept(projectId: string): string {
  try {
    return localStorage.getItem(keyOf(projectId)) ?? "";
  } catch {
    return "";
  }
}

/** He says what is in it, and sees what it costs. */
export function NewPictureButton({ projectId, size }: { projectId: string; size: Size }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState(() => kept(projectId));
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  const write = (text: string) => {
    setWords(text);
    try {
      localStorage.setItem(keyOf(projectId), text);
    } catch {
      // It is still in the field.
    }
  };
  const ask = () => {
    if (!words.trim()) return;
    close();
    askForPicture(store, projectId, words.trim(), size);
  };
  return (
    <>
      <Button ref={button} look="quiet" icon={<Plus />} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        New picture
      </Button>
      <Popover open={open} onClose={close} anchor={button} label="Describe a new picture" className="new-picture">
        <div data-own-undo="">
          <InlineText label="What is in the picture" placeholder="What’s in the picture?" value={words} onChange={write} onSubmit={ask} />
        </div>
        <Button look="primary" keys="enter" disabled={!words.trim()} onClick={ask} {...does("Asks what this picture costs. It costs credits, and is made right away when the director approved it before", { cost: "unknown" })}>
          See the price
        </Button>
      </Popover>
    </>
  );
}

const AGAIN = "Has the picture made again. It costs credits";

type MadePicturesProps = { projectId: string; currentId: string | undefined; onUse: (assetId: string) => void };

/** The picture on its way, then the ones to choose from. Nothing goes on the design by itself. */
export function MadePictures({ projectId, currentId, onUse }: MadePicturesProps) {
  const store = useStore();
  const text = useSelect((each) => JSON.stringify(makingIn(each, projectId)));
  // Read again when it changed. The text only says that it did.
  const { shot, standing, ready } = useMemo(() => makingIn(store, projectId), [store, projectId, text]);
  const { trouble, asking } = useBooking(bookingFor(store, projectId));
  const stopped = useSelect((each) => (shot ? stoppers(each)[0] : undefined));
  if (!shot) return null;
  const again = () => void bookingFor(store, projectId).shoot([shot.id]);
  const waiting = ready.filter(({ data }) => data.assetId !== currentId);
  return (
    <div className="made" aria-live="polite">
      {stopped && <Trouble tone="attention" words={whyStopped(stopped)} action="Let it go on" spends="Lets paid work go on" onAct={() => void resume(store, stopped.data.paid?.provider ?? "")} />}
      {trouble && !asking && standing.type !== "unknown" && <Trouble words={trouble} action="Try again" onAct={again} spends={AGAIN} />}
      {standing.type === "running" && (
        <div className="made-running">
          <Threading running={standing} size={72} />
          <span>
            <b>{standing.message}</b>
            <Gossip id={standing.take.id} />
          </span>
        </div>
      )}
      {standing.type === "failed" && <Trouble words={standing.why} action="Try again" onAct={again} spends={AGAIN} />}
      {standing.type === "unknown" && <UnknownTake key={standing.job.id} job={standing.job} />}
      {waiting.length > 0 && (
        <div className="made-ready" role="group" aria-label="New pictures">
          {waiting.map((take) => (
            <Made
              key={take.id}
              assetId={take.data.assetId}
              onUse={(id) => {
                const its = store.get("shot", take.data.shotId);
                if (its) pickTake(store, its, take);
                onUse(id);
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Made({ assetId, onUse }: { assetId: string | undefined; onUse: (id: string) => void }) {
  const url = useSelect((store) => pictureUrlOf(store, assetId));
  if (!assetId || !url) return null;
  return (
    <BareButton type="button" aria-label="Use this new picture" data-tip="Use this one" onClick={() => onUse(assetId)}>
      <img src={url} alt="" draggable={false} />
    </BareButton>
  );
}
