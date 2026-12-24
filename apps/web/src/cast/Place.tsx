import { useCallback, useRef, useState } from "react";
import { carry, posterOf, shapeOf, stillOf, useDropTarget } from "../media";
import type { EntityOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { type Store, useSelect, useStore } from "../store";
import { Button, Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { Check, Play, Plus } from "../ui/icons";
import { useInLook, useLookId, useMakingHere } from "./in-look";
import { frontOf, isPartOfWhole, makeAgain } from "./making";
import { Off } from "./Off";
import { isOfOldFront } from "./old-front";
import { PictureMenu } from "./PictureMenu";
import { usePlacing } from "./placing";
import { fits, isOne, nameOf, picturesIn, type Place, takeOff, type Target } from "./sheet";
import { is, opens } from "../ui/is";

/** Narrow, so what is there leads. */
export const EMPTY_SHAPE = 0.4;

export type Shown = Target & Partial<Pick<Place, "assetId" | "candidateIds">>;
type Character = EntityOf<"character">;

const isPhoto = (asset: EntityOf<"asset">) => asset.data.photoOfPerson === true;

/** Every picture of a place, the one it shows first: the approved one, or the first he could approve. */
export function picturesOf(store: Store, { assetId, candidateIds = [] }: Shown, data: Character["data"]): EntityOf<"asset">[] {
  const pictures = picturesIn({ candidateIds, ...(assetId && { assetId }) }).flatMap((id) => store.get("asset", id) ?? []);
  // Photos are there to compare with, and who they were comes after who they are.
  const last = (one: EntityOf<"asset">) => (one.id === assetId ? 0 : isPhoto(one) ? 2 : isOfOldFront(store, data, one.id) ? 1 : 0);
  return pictures.toSorted((a, b) => last(a) - last(b));
}

type PlacePictureProps = {
  character: Character;
  shown: Shown;
  /** How wide an empty one is for its height. */
  emptyShape?: number;
  share?: (element: HTMLElement | null) => (() => void) | undefined;
  /** For a picture that only stands in for this place: what it is, and what a press does. */
  standIn?: { name: string; onPress: (beside: HTMLElement) => void };
  /** The largest copy there is, for a picture that is shown large. */
  isLarge?: boolean;
};

/** One place on the sheet: its picture with a name under it, or a quiet outline. */
export function PlacePicture({ character, shown, emptyShape = EMPTY_SHAPE, share, standIn, isLarge = false }: PlacePictureProps) {
  const { held, guess, put, drop, find } = usePlacing();
  const making = useMakingHere();
  const pictures = useSelect((store) => picturesOf(store, shown, character.data));
  /** How many of them show who they were. Those are the last ones before the photos. */
  const older = useSelect((store) => pictures.filter((one) => one.id !== shown.assetId && isOfOldFront(store, character.data, one.id)).length);
  const [isOpen, setOpen] = useState(false);
  const caption = useRef<HTMLElement>(null);
  const { over, target } = useDropTarget((what) => drop(shown, what));
  const [picture] = pictures;
  const name = standIn?.name ?? nameOf(shown);
  // One that is marked as a photo later is approved no longer, whoever marked it.
  const isApproved = picture !== undefined && picture.id === shown.assetId && !isPhoto(picture);
  const takes = held !== null && fits(held.data, shown);
  const isGuess = takes && guess !== null && guess.place === shown.place && guess.feeling === shown.feeling && shown.outfitId === undefined;
  const isAgain = making.again.some((one) => one.place === shown.place && one.feeling === shown.feeling && (one.over === undefined || picture === undefined || (shown.candidateIds ?? []).concat(shown.assetId ?? []).includes(one.over)));
  const isNone = older === pictures.filter((one) => !isPhoto(one)).length;
  const isComing = isAgain || (making.isWhole && isNone && isPartOfWhole(shown)) || (making.isFront && !picture && shown.place === "front");
  const source = picture && (isLarge ? stillOf(picture.data) : posterOf(picture.data));
  return (
    <figure
      className="sheet-place"
      data-state={isApproved ? "approved" : picture ? "waits" : "empty"}
      data-over={over ? "" : undefined}
      data-guess={isGuess ? "" : undefined}
      data-coming={isComing ? "" : undefined}
      style={{ "--shape": picture ? shapeOf(picture.data) : emptyShape }}
      {...target}
      {...is("place", character.id, shown.id ?? `${shown.place}/${shown.feeling ?? ""}`, isComing ? (isAgain ? "another is being drawn" : "on its way") : "")}
    >
      <BareButton
        ref={share}
        type="button"
        {...opens(takes ? "Puts the picture they hold here" : picture ? "Opens it large, to choose another or to say what’s off" : "Looks for a picture to put here")}
        data-takes={takes ? "" : undefined}
        aria-label={takes ? `Put it in ${name}` : picture ? `Look at ${name}` : `Add ${name}`}
        onClick={(event) => {
          if (takes) put(shown, [held.id]);
          else if (standIn) standIn.onPress(event.currentTarget);
          else if (picture) setOpen((was) => !was);
          else find(shown, event.currentTarget);
        }}
      >
        {source ? <img src={source} alt="" draggable={false} decoding="async" loading={isLarge ? "eager" : "lazy"} /> : !isComing && <Plus />}
        {picture?.data.media === "video" && <Play className="sheet-plays" />}
      </BareButton>
      <figcaption ref={caption}>
        {standIn ? <span>{name}</span> : <Name character={character} shown={shown} />}
        {isComing ? <small>{isAgain ? "Drawing another" : "On its way"}</small> : <Behind pictures={pictures} isApproved={isApproved} older={older} />}
      </figcaption>
      <Popover open={isOpen && picture !== undefined} onClose={useCallback(() => setOpen(false), [])} anchor={caption} label={name} className="sheet-choices">
        {isOpen && <Choices character={character} shown={shown} pictures={pictures} onDone={() => setOpen(false)} />}
      </Popover>
    </figure>
  );
}

/** How many wait behind it, or that none is approved yet. */
function Behind({ pictures, isApproved, older }: { pictures: readonly EntityOf<"asset">[]; isApproved: boolean; older: number }) {
  const [first] = pictures;
  if (!first) return null;
  if (isApproved) return pictures.length > 1 && <small>+{pictures.length - 1}</small>;
  if (isPhoto(first)) return <small data-asks="">Only a photo</small>;
  const free = pictures.filter((each) => !isPhoto(each)).length - older;
  if (free === 0) return <small>As they were before</small>;
  return free > 1 ? <small data-asks="">{`Choose from ${free}`}</small> : <small>New</small>;
}

/** The name of a place. Poses, hands and other faces have the name he gives them. */
function Name({ character: { id, data }, shown }: { character: Character; shown: Shown }) {
  const store = useStore();
  const inLook = useInLook(id);
  const { id: placeId, label = "" } = shown;
  if (placeId === undefined || isOne(shown)) return <span>{nameOf(shown)}</span>;
  const rename = (text: string) => {
    const sheet = (data.sheet ?? []).map((place) => {
      if (place.id !== placeId) return place;
      const { label: _, ...rest } = place;
      return text ? { ...rest, label: text } : rest;
    });
    store.change("Name a picture", (tx) => tx.patch("character", id, inLook({ sheet })));
  };
  return <DraftText name={`place.${placeId}`} label={`What ${nameOf(shown)} shows`} placeholder="Name it" value={label} onFinish={rename} />;
}

type ChoicesProps = { character: Character; shown: Shown; pictures: readonly EntityOf<"asset">[]; onDone: () => void };

/** Everything that is in one place: one of them large, to say what is off about it, and the others beside it to choose from. */
function Choices({ character, shown, pictures, onDone }: ChoicesProps) {
  const store = useStore();
  const inLook = useInLook(character.id);
  const lookId = useLookId();
  const { put, find } = usePlacing();
  const [lookingAt, setLookingAt] = useState(pictures[0]?.id);
  const large = pictures.find(({ id }) => id === lookingAt) ?? pictures[0];
  const front = frontOf(character.data);
  if (!large) return null;
  const isOn = large.id === shown.assetId && !isPhoto(large);
  const out = () => store.change("Take a picture off the sheet", (tx) => shown.id && tx.patch("character", character.id, inLook(takeOff(character.data, shown.id, large.id))));
  // Everything is made to match the front, so without one there is nothing to draw it from. The front of another look comes from the first.
  const canDraw = (front !== undefined || (lookId !== undefined && shown.place === "front")) && large.data.media === "image" && !isPhoto(large) && character.data.likeness !== "blocked";
  return (
    <div className="sheet-choice">
      {canDraw ? (
        <Off
          key={large.id}
          asset={large}
          name={nameOf(shown)}
          onAgain={(note) => {
            makeAgain(store, character, shown, large.id, note, lookId);
            onDone();
          }}
        />
      ) : (
        <img className="sheet-choice-only" src={stillOf(large.data) ?? ""} alt={large.data.name} style={{ "--ratio": shapeOf(large.data) }} />
      )}
      <div className="sheet-choice-does">
        {isOn ? (
          <span>
            <Check /> On the sheet
          </span>
        ) : isPhoto(large) ? (
          <span>A photo, to compare with</span>
        ) : (
          <Button
            onClick={() => {
              put(shown, [large.id]);
              onDone();
            }}
          >
            Use this one
          </Button>
        )}
        {shown.id && <PictureMenu character={character} asset={large} out={{ id: "out", label: "Take it off the sheet", onSelect: out }} />}
      </div>
      <ul>
        {pictures.length > 1 &&
          pictures.map((asset) => (
            <li key={asset.id}>
              <BareButton type="button" draggable aria-label={`Look at ${asset.data.name}`} aria-pressed={asset === large} onClick={() => setLookingAt(asset.id)} onDragStart={(event) => carry(event.dataTransfer, { kind: "asset", ids: [asset.id] }, asset.data.name)}>
                <img src={posterOf(asset.data) ?? ""} alt="" style={{ aspectRatio: shapeOf(asset.data) }} />
              </BareButton>
            </li>
          ))}
        <li>
          <BareButton type="button" className="sheet-another" aria-label="Put in a picture of your own" onClick={(event) => find(shown, event.currentTarget)}>
            <Plus />
          </BareButton>
        </li>
      </ul>
    </div>
  );
}
