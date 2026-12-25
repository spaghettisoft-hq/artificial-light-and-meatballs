import { useEffect, useRef } from "react";
import { carry, posterOf, shapeOf } from "../media";
import { type EntityOf, newId } from "../protocol";
import { useCommands } from "../shell/commands";
import { useIncoming, useSelect, useStore } from "../store";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { FileText } from "../ui/icons";
import { PictureMenu } from "./PictureMenu";
import { useInLook, useLookId } from "./in-look";
import { inOtherLooks } from "./looks";
import { usePlacing } from "./placing";
import { type Moved, nameOf, putIn, unplaced } from "./sheet";
import { suggest } from "./suggest";

/** Pictures he has and has not placed. It stays in reach while he scrolls, and goes when it is empty. */
export function Pile({ character }: { character: EntityOf<"character"> }) {
  const store = useStore();
  const { id: characterId, data } = character;
  const inLook = useInLook(characterId);
  const { held, hold } = usePlacing();
  const lookId = useLookId();
  const pictures = useSelect((each) => {
    const elsewhere = inOtherLooks(each.get("character", characterId)?.data ?? data, lookId);
    return unplaced(data).filter((id) => !elsewhere.has(id)).flatMap((id) => each.get("asset", id) ?? []);
  }).filter((asset) => asset.data.media !== "audio");
  const arriving = useIncoming().filter(({ goal, mime }) => goal.to === "entity" && goal.id === characterId && !mime.startsWith("audio/"));
  const box = useKeyboardWay(held?.id ?? null);
  if (pictures.length + arriving.length === 0) return null;

  const guesses = pictures.flatMap((asset) => {
    const place = suggest(asset.data);
    return place ? [{ asset, place }] : [];
  });
  const placeAll = () =>
    store.change("Place pictures", (tx) => {
      const patch = guesses.reduce<Partial<Moved>>((all, { asset, place }) => putIn({ ...data, ...all }, place, asset.id, { newId, isPhoto: false }), {});
      tx.patch("character", characterId, inLook(patch));
    });
  const takeOut = (id: string) =>
    store.change("Take out a picture", (tx) => tx.patch("character", characterId, inLook({ referenceAssetIds: data.referenceAssetIds.filter((each) => each !== id) })));

  return (
    <section className="sheet-pile" ref={box} data-held={held ? "" : undefined} aria-label="Pictures to place">
      <p>{held ? "Now choose where it goes" : data.stage === "mockup" ? "ALM draws them from this" : pictures.length === 1 ? "One picture to place" : `${pictures.length} pictures to place`}</p>
      <ul>
        {pictures.map((asset) => {
          const { id, data: file } = asset;
          const guess = guesses.find((each) => each.asset.id === id)?.place;
          const poster = posterOf(file);
          return (
            <li key={id}>
              <BareButton
                type="button"
                draggable
                aria-pressed={held?.id === id}
                aria-label={`Place ${file.name}`}
                onClick={() => hold(held?.id === id ? null : id)}
                onDragStart={(event) => {
                  carry(event.dataTransfer, { kind: "asset", ids: [id] }, file.name);
                  hold(id);
                }}
                onDragEnd={() => hold(null)}
              >
                {poster ? <img src={poster} alt="" draggable={false} style={{ aspectRatio: shapeOf(file) }} /> : <FileText />}
                <span>{file.photoOfPerson ? "A photo" : guess && `${nameOf(guess)}?`}</span>
              </BareButton>
              <PictureMenu character={character} asset={asset} out={{ id: "out", label: "Take it out", onSelect: () => takeOut(id) }} />
            </li>
          );
        })}
        {arriving.map(({ id, name, picture, mime, fraction }) => (
          <li key={id} data-arriving="" aria-label={`Adding ${name}`}>
            {mime.startsWith("image/") && <img src={picture} alt="" />}
            <i style={{ transform: `scaleX(${fraction})` }} />
          </li>
        ))}
      </ul>
      {held ? (
        <Button onClick={() => hold(null)}>Never mind</Button>
      ) : (
        guesses.length > 0 && data.stage !== "mockup" && <Button onClick={placeAll}>{guesses.length === pictures.length ? "Place them all" : `Place these ${guesses.length}`}</Button>
      )}
    </section>
  );
}

/** From the pile to the place it probably goes, back to the pile, and Escape to put it down. */
function useKeyboardWay(heldId: string | null) {
  const box = useRef<HTMLElement>(null);
  const { hold } = usePlacing();
  const last = useRef(heldId);
  const isHolding = heldId !== null;
  useCommands(isHolding ? [{ id: "sheet.put-down", title: "Put the picture back in the pile", group: "Character", keys: "escape", keyOnly: true, run: () => hold(null) }] : [], String(isHolding));
  useEffect(() => {
    const was = last.current;
    last.current = heldId;
    if (was === heldId) return;
    const sheet = box.current?.closest(".sheet");
    const byKeys = document.activeElement === document.body || document.activeElement?.matches(":focus-visible");
    if (heldId) {
      const place = sheet?.querySelector<HTMLElement>("[data-guess] > [data-takes]") ?? sheet?.querySelector<HTMLElement>("[data-state=empty] > [data-takes]");
      if (byKeys) place?.focus({ preventScroll: true });
      place?.scrollIntoView({ block: "center", behavior: "smooth" });
    } else if (byKeys) box.current?.querySelector<HTMLElement>("li > button")?.focus({ preventScroll: true });
  }, [heldId]);
  return box;
}
