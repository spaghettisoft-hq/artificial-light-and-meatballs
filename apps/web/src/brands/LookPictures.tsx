import { fullOf, posterOf } from "../media";
import { MOST_LOOK_PICTURES } from "../production/place-picture";
import { productAt } from "../products/products";
import type { EntityOf } from "../protocol";
import { same, useSelect, useStore } from "../store";
import { Button, MenuButton } from "../ui";
import { Ellipsis } from "../ui/icons";
import { AddFile } from "./AddFile";
import type { KitProps } from "./Kit";
import { is } from "../ui/is";

/** Marks a file that somebody suggests as a picture of the look of a product. Only he puts one on the kit. */
export const offerTag = (productId: string): string => `look-offer:${productId}`;

/** Pictures that show how everybody in its films is made. All of them go along with every drawing. */
export function LookPictures({ kit, readOnly, write }: KitProps) {
  const store = useStore();
  const ids = kit.data.lookAssetIds ?? [];
  const tag = offerTag(kit.data.productId ?? kit.id);
  const pictures = useSelect((each) => ids.flatMap((id) => each.get("asset", id) ?? []).filter(isShown), same);
  const offers = useSelect((each) => each.list("asset").filter((one) => one.data.tags.includes(tag) && one.data.rights !== "blocked" && isShown(one)).slice(0, MOST_LOOK_PICTURES), same);
  // To the pictures there are by now. Several can come before the next render.
  const add = (added: readonly string[], label: string) => write(label, { lookAssetIds: [...new Set([...((productAt(store, kit.id)?.kit ?? kit).data.lookAssetIds ?? []), ...added])] });
  if (readOnly && pictures.length === 0) return null;
  if (pictures.length === 0 && offers.length > 0) {
    return (
      <div className="kit-pictures" data-alike="">
        <Row pictures={offers} />
        <p>
          <Button onClick={() => add(offers.map(({ id }) => id), "Use these for every drawing")}>{offers.length > 1 ? "Use these for every drawing" : "Use this for every drawing"}</Button>
          <span>So whoever draws sees how everybody is made. Without it, they go by the words alone.</span>
        </p>
      </div>
    );
  }
  return (
    <div className="kit-pictures" data-alike="">
      <Row pictures={pictures} {...(!readOnly && { onRemove: (id: string) => write("Take out a picture of the look", { lookAssetIds: ids.filter((one) => one !== id) }) })} />
      {!readOnly && (
        <p>
          {pictures.length < MOST_LOOK_PICTURES && <AddFile label="Add a picture of the look" media="image" chosen={ids} onAdd={(id) => add([id], "Add a picture of the look")} />}
          <span>{pictures.length > 0 ? `${pictures.length > 1 ? "These go" : "This goes"} along with every drawing.` : "Add a still from a finished film, best with somebody you made up, and every drawing is made like it."}</span>
        </p>
      )}
    </div>
  );
}

type Asset = EntityOf<"asset">;
const isShown = ({ data }: Asset): boolean => data.media === "image" && posterOf(data) !== null;

function Row({ pictures, onRemove }: { pictures: readonly Asset[]; onRemove?: (id: string) => void }) {
  return (
    <ul>
      {pictures.map(({ id, data }) => (
        <li key={id} {...is("asset", id)}>
          <img src={posterOf(data) ?? fullOf(data) ?? ""} alt={data.name.replace(/\.\w+$/, "")} draggable={false} />
          {onRemove && <MenuButton label={`More for ${data.name}`} icon={<Ellipsis />} align="end" items={[{ id: "remove", label: "Take it out", onSelect: () => onRemove(id) }]} />}
        </li>
      ))}
    </ul>
  );
}
