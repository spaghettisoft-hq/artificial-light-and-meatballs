import { useRef } from "react";
import type { EntityOf } from "../protocol";
import { EditableText } from "../shell/EditableText";
import { MenuButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Plus } from "../ui/icons";
import { useMakingHere } from "./in-look";
import { isPartOfWhole } from "./making";
import { Part } from "./Part";
import { PlacePicture } from "./Place";
import { usePlacing } from "./placing";
import { FEELINGS, fits, missingFeelings, nameOf, placesOf, type Target } from "./sheet";

type Character = EntityOf<"character">;
type RowProps = { character: Character; places: readonly Target[]; free?: readonly Target[]; freeShape?: number };

/** Pictures side by side. While he holds one, the places it could go stand after them. */
export function Row({ character, places, free = [], freeShape = 1 }: RowProps) {
  const { held } = usePlacing();
  const { isWhole } = useMakingHere();
  const open = free.filter((each) => (held ? fits(held.data, each) : isWhole && isPartOfWhole(each)));
  return (
    <div className="sheet-pictures">
      {[...places, ...open].map((each) => (
        <PlacePicture key={each.id ?? nameOf(each)} character={character} shown={each} emptyShape={freeShape} />
      ))}
    </div>
  );
}

const ANOTHER: Target = { place: "face" };

export function Faces({ character }: { character: Character }) {
  const { held, find } = usePlacing();
  const { data } = character;
  const faces = placesOf(data, "face").toSorted((a, b) => rank(a) - rank(b));
  const missing = missingFeelings(data).map((feeling): Target => ({ place: "face", feeling }));
  const isEmpty = faces.length === 0;
  const { isWhole } = useMakingHere();
  const isPlacing = held?.data.media === "image" || isWhole;
  return (
    <Part title="Faces" isEmpty={isEmpty} {...(!isEmpty && { add: "Add a face", onAdd: (beside) => find(ANOTHER, beside) })}>
      <div className="sheet-stack">
        {(!isEmpty || isPlacing) && <Row character={character} places={faces} free={[...missing, ANOTHER]} />}
        {missing.length > 0 && !isPlacing && (
          <p className="sheet-missing">
            {!isEmpty && <span>Still to come</span>}
            {missing.map((each) => (
              <BareButton key={each.feeling} type="button" onClick={(event) => find(each, event.currentTarget)}>
                {nameOf(each)}
              </BareButton>
            ))}
          </p>
        )}
      </div>
    </Part>
  );
}

/** Calm first, and the ones he named himself after those every sheet has. */
const rank = ({ feeling }: Target) => (feeling ? FEELINGS.indexOf(feeling) : FEELINGS.length);

const BODY: readonly Target[] = [{ place: "pose" }, { place: "hands" }, { place: "clip" }];

/** How they stand, what their hands do, and how they move, in words and in a short clip. */
export function Body({ character }: { character: Character }) {
  const { id, data } = character;
  const { held, find } = usePlacing();
  const places = placesOf(data, "clip", "pose", "hands");
  const { isWhole } = useMakingHere();
  const free = BODY.filter(({ place }) => (place !== "clip" && !isWhole) || !places.some((each) => each.place === place));
  const hasRow = places.length > 0 || held !== null || isWhole;
  const adds = useRef<HTMLSpanElement>(null);
  const add = (
    <span ref={adds}>
      <MenuButton label="Add a pose, hands or a clip" icon={<Plus />} items={free.map((each) => ({ id: each.place, label: nameOf(each), onSelect: () => adds.current && find(each, adds.current) }))} />
    </span>
  );
  const moves = <EditableText kind="character" id={id} field="mannerisms" label="How they move" placeholder="How they move, what they do with their hands" multiline />;
  return (
    <Part title="Body" isEmpty={!hasRow && !data.mannerisms} beside={add} {...(hasRow && { aside: moves })}>
      {hasRow ? <Row character={character} places={places} free={free} freeShape={0.6} /> : moves}
    </Part>
  );
}
