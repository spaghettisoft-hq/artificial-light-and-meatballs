import { fullOf, posterOf } from "../media";
import { productAt } from "../products/products";
import { useSelect, useStore } from "../store";
import { MenuButton } from "../ui";
import { Ellipsis } from "../ui/icons";
import { AddFile } from "./AddFile";
import type { KitProps } from "./Kit";
import { is } from "../ui/is";

/** The product as somebody holds it. The first goes along with every drawing that shows it, so that is the big one. */
export function ProductPictures({ kit, readOnly, write }: KitProps) {
  const store = useStore();
  const ids = kit.data.productAssetIds ?? [];
  const pictures = useSelect((each) => ids.flatMap((id) => each.get("asset", id) ?? []).filter(({ data }) => posterOf(data) !== null));
  // To the pictures there are by now. Several can come before the next render.
  const add = (added: string) => write("Add a picture of the product", { productAssetIds: [...new Set([...((productAt(store, kit.id)?.kit ?? kit).data.productAssetIds ?? []), added])] });
  if (readOnly && pictures.length === 0) return null;
  return (
    <div className="kit-pictures">
      <ul>
        {pictures.map(({ id, data }, index) => (
          <li key={id} {...is("asset", id)}>
            <img src={posterOf(data) ?? fullOf(data) ?? ""} alt={data.name} draggable={false} />
            {!readOnly && (
              <MenuButton
                label={`More for ${data.name}`}
                icon={<Ellipsis />}
                align="end"
                items={[
                  ...(index === 0 ? [] : [{ id: "first", label: "Draw it like this one", onSelect: () => write("Choose the picture of the product", { productAssetIds: [...new Set([id, ...ids])] }) }]),
                  { id: "remove", label: "Take it out", onSelect: () => write("Take out a picture of the product", { productAssetIds: ids.filter((one) => one !== id) }) },
                ]}
              />
            )}
          </li>
        ))}
      </ul>
      {!readOnly && (
        <p>
          <AddFile label="Add a picture of it" media="image" chosen={ids} onAdd={add} />
          <span>{pictures.length > 0 ? "The first one goes along to the drawings that show it. Best with nobody in it, or they turn up in the film." : "Add a picture of it, with nobody in it, and drawings get it right."}</span>
        </p>
      )}
    </div>
  );
}
