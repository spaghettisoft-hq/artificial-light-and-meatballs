import { shapeOf } from "../media";
import { useShared } from "../motion";
import type { EntityOf } from "../protocol";
import { useSelect } from "../store";
import { Button } from "../ui";
import { useLookId, useMakingHere } from "./in-look";
import { DrawTheRest } from "./MakingBar";
import { NewerFront, useNewerFront } from "./NewerFront";
import { EMPTY_SHAPE, PlacePicture, picturesOf, type Shown } from "./Place";
import { usePlacing } from "./placing";
import { VIEWS, viewsOf } from "./sheet";

/** Them from every side, all at one height and on one floor. */
export function Turnaround({ character }: { character: EntityOf<"character"> }) {
  const { id, data } = character;
  const { held, put, find } = usePlacing();
  const known = viewsOf(data);
  const lookId = useLookId();
  const { isFront } = useMakingHere();
  const { fronts, keep } = useNewerFront(character);
  // Before there is a front view, the portrait leads as it always has. The other sides have nothing to match yet. It is no picture of another look.
  const portrait = useSelect((store) => lookId !== undefined ? undefined : data.referenceAssetIds.flatMap((ref) => store.get("asset", ref) ?? []).find((asset) => asset.data.media !== "audio"));
  const isStart = known.length === 0 && !held;
  const all: Shown[] = VIEWS.map((place) => known.find((each) => each.place === place) ?? { place });
  const start: Shown = { place: "front", ...(portrait && { assetId: portrait.id }) };
  const choose = (beside: HTMLElement) => find({ place: "front" }, beside);
  const places = isStart ? [start] : all;
  const shapes = useSelect((store) => places.map((each) => picturesOf(store, each, data)[0]).map((asset) => (asset ? shapeOf(asset.data) : EMPTY_SHAPE)));
  const share = useShared(`character:${id}`, shapes[0] ?? 1);
  const who = data.name || "them";
  const canBeFront = isStart && portrait?.data.media === "image" && !portrait.data.photoOfPerson;
  // Links from other rooms lead here for this, such as from a drawing that needs to know what they look like.
  const asks = !held && !known.some(({ place }) => place === "front") && !(isStart && !portrait);
  return (
    <div className="turnaround" data-start={isStart && !portrait ? "" : undefined}>
      <div style={{ "--shapes": shapes.reduce((sum, each) => sum + each, 0), gridTemplateColumns: shapes.map((each) => `minmax(0, ${each * 100}fr)`).join(" ") }}>
        {places.map((shown, index) => (
          <PlacePicture key={shown.place} character={character} shown={shown} isLarge {...(index === 0 && { share })} {...(isStart && portrait && { standIn: { name: "Portrait", onPress: choose } })} />
        ))}
      </div>
      {asks && (
        <div className="turnaround-start">
          <p>{canBeFront ? `Is this ${who} from the front? Everything else is made to match it.` : `Which picture shows ${who} from the front? Everything else is made to match it.`}</p>
          {canBeFront && (
            <Button look="primary" onClick={() => portrait && put({ place: "front" }, [portrait.id])}>
              This is the front view
            </Button>
          )}
          <Button onClick={(event) => choose(event.currentTarget)}>Choose {canBeFront ? "another" : "one"}</Button>
        </div>
      )}
      {!held && fronts && <NewerFront fronts={fronts} name={who} onKeep={keep} />}
      {!held && !isStart && !fronts && <DrawTheRest character={character} />}
      {isStart && !portrait && !isFront && <p className="turnaround-start">Start with one picture of {who} from the front. Drop it here, or choose one.</p>}
    </div>
  );
}
