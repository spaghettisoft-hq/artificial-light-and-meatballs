import { type ReactNode, useCallback, useRef, useState } from "react";
import type { Wish } from "../cards/note";
import { startWork } from "../crew/jobs";
import { shapeOf, stillOf } from "../media";
import { type EntityOf, newId } from "../protocol";
import { productsOf } from "../products/products";
import { useSelect, useStore } from "../store";
import { keepLocal, readLocal } from "../store/local";
import { Button, MenuList, Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { decideVersions } from "./front-choice";
import { useMakingHere } from "./in-look";
import { Off } from "./Off";

type Character = EntityOf<"character">;
/** Every front is drawn in this shape. ALM measures a file a moment after it arrives. */
const UPRIGHT = 2 / 3;

type Version = NonNullable<Character["data"]["mockups"]>[number];

/** Somebody new, before he has said yes: a few ways they could look, from the front. One of them becomes this person. */
export function Versions({ character }: { character: Character }) {
  const store = useStore();
  const { id, projectId, data } = character;
  const { versions: coming, failed } = useMakingHere();
  const { mockups = [], name, description } = data;
  const known = useSelect((each) => mockups.flatMap(({ assetId }) => each.get("asset", assetId) ?? []));
  const shown = mockups.flatMap((version) => {
    const asset = known.find((one) => one.id === version.assetId);
    return asset ? [{ version, asset }] : [];
  });
  // The words can only be drawn once somebody has said a few.
  const canDraw = `${description}${data.referenceAssetIds.join("")}`.trim() !== "" && data.likeness !== "blocked";
  const { productId, picker } = useWorkspace();
  const whose = productId !== undefined && { productId };
  const more = () => startWork(store, "mockup", projectId, { characterId: id, count: 3, ...whose });
  const again = (over: string, note: Wish) => startWork(store, "mockup", projectId, { characterId: id, count: 1, over, note, ...whose });
  /** The words of a version come with it, so the picture and what is said of them are never about two people. */
  const go = ({ assetId, description: looks, wardrobe }: Version) => {
    store.change(`Say yes to ${name || "somebody new"}`, (tx) =>
      tx.patch("character", id, {
        stage: "approved", description: looks || data.description, wardrobe: wardrobe || data.wardrobe,
        // It leads, so Cast and Production show this face, and not the photo it was drawn from.
        referenceAssetIds: [...new Set([assetId, ...data.referenceAssetIds])],
        sheet: [...(data.sheet ?? []).filter(({ place }) => place !== "front"), { id: newId(), place: "front", assetId, candidateIds: [] }],
      }));
    // The others are no question any more, in no film.
    const newest = mockups.at(-1);
    if (newest) decideVersions(id, newest.assetId);
    startWork(store, "develop", projectId, { characterId: id });
  };
  return (
    <section className="new-face" aria-label={`How ${name || "they"} could look`}>
      <ul>
        {shown.map(({ version, asset }, index) => (
          <OneVersion key={asset.id} number={index + 1} asset={asset} onGo={() => go(version)} onAgain={(note) => again(asset.id, note)} />
        ))}
        {Array.from({ length: coming }, (_, index) => (
          <li key={`coming-${index}`} className="sheet-place" data-state="empty" data-coming="" style={{ "--shape": UPRIGHT }}>
            <span className="new-face-empty" />
            <p>On its way</p>
          </li>
        ))}
      </ul>
      <footer>
        <p role="status">
          {failed && coming === 0 ? failed : shown.length > 0 ? "Press one to say what’s off, or take the one that is them. ALM makes everything else from it." : coming > 0 ? "ALM is drawing them. The first one takes about half a minute." : canDraw ? "ALM draws three versions to choose from." : "Say in a sentence what they look like, or drop a photo. Then ALM draws them."}
        </p>
        {/* Somebody from a film gets that film's look. */}
        {projectId === null && picker}
        {coming === 0 && (
          <Button look={shown.length === 0 ? "primary" : "plain"} disabled={!canDraw} onClick={more}>
            {shown.length === 0 ? "Draw three versions" : "Three others"}
          </Button>
        )}
      </footer>
    </section>
  );
}

const LAST = "alm.cast.workspace";

/** Whose look somebody new gets: the workspace he chose last, or else the first. With one there is nothing to choose. */
function useWorkspace(): { productId: string | undefined; picker: ReactNode } {
  const all = useSelect(productsOf);
  const [chosen, setChosen] = useState(() => readLocal(LAST));
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const one = all.find(({ id }) => id === chosen) ?? all[0];
  const choose = (id: string) => {
    keepLocal(LAST, id);
    setChosen(id);
  };
  const close = useCallback(() => setOpen(false), []);
  const picker = all.length > 1 && one && (
    <>
      <Button ref={button} look="quiet" aria-haspopup="menu" aria-expanded={isOpen} onClick={() => setOpen((was) => !was)}>
        In the look of {one.name}
      </Button>
      <MenuList open={isOpen} onClose={close} anchor={button} label="Whose look they get" items={all.map(({ id, name }) => ({ id, label: name, checked: id === one.id, onSelect: () => choose(id) }))} />
    </>
  );
  return { productId: one?.id, picker };
}

function OneVersion({ number, asset, onGo, onAgain }: { number: number; asset: EntityOf<"asset">; onGo: () => void; onAgain: (note: Wish) => void }) {
  const [isOpen, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const name = `Version ${number}`;
  return (
    <li>
      <BareButton ref={button} type="button" aria-label={`Look at ${name.toLowerCase()}`} aria-expanded={isOpen} style={{ aspectRatio: asset.data.width ? shapeOf(asset.data) : UPRIGHT }} onClick={() => setOpen((was) => !was)}>
        <img src={stillOf(asset.data) ?? ""} alt={name} draggable={false} />
      </BareButton>
      <p>
        <span>{name}</span>
        <Button look="primary" onClick={onGo}>
          This is them
        </Button>
      </p>
      <Popover open={isOpen} onClose={useCallback(() => setOpen(false), [])} anchor={button} label={name} className="sheet-choices" side="right">
        {isOpen && (
          <Off
            asset={asset}
            name={name}
            onAgain={(note) => {
              onAgain(note);
              setOpen(false);
            }}
          />
        )}
      </Popover>
    </li>
  );
}
