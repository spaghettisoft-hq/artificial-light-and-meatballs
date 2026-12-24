import { useRef } from "react";
import { fullOf, posterOf, useDropTarget } from "../media";
import { useSelect, useStore } from "../store";
import { MenuButton } from "../ui";
import { Ellipsis } from "../ui/icons";
import { productAt } from "../products/products";
import { AddFile } from "./AddFile";
import { bringToKit } from "./bring-to-kit";
import { grounds, inkOn } from "./ink";
import type { KitProps } from "./Kit";
import { is } from "../ui/is";

/** Every logo on a color it will really sit on. The first is the master, and it gets the room. */
export function Logos({ kit, readOnly, write }: KitProps) {
  const store = useStore();
  const ids = kit.data.logoAssetIds;
  const logos = useSelect((store) => ids.flatMap((id) => store.get("asset", id) ?? []));
  // Print masters are part of the kit, and a page cannot draw them.
  const drawn = logos.filter(({ data }) => posterOf(data) !== null);
  const files = logos.filter((asset) => !drawn.includes(asset));
  const [light, dark] = grounds(kit.data.colors);
  // To the logos there are by now. Several can come before the next render.
  const add = (added: string) => write("Add a logo", { logoAssetIds: [...new Set([...(productAt(store, kit.id)?.kit ?? kit).data.logoAssetIds, added])] });
  // A copy takes a moment, and the kit may have changed by then.
  const latest = useRef(add);
  latest.current = add;
  const bring = async (dropped: readonly string[]) => {
    // One after another, because the first is the master.
    for (const id of dropped) await bringToKit(store, id, (own) => latest.current(own));
  };
  const { over, target } = useDropTarget(({ carried }) => carried?.kind === "asset" && !readOnly && void bring(carried.ids), "carried");
  return (
    <section className="kit-logos" aria-label="Logos" data-over={over ? "" : undefined} {...target}>
      <ul>
        {drawn.map((asset, index) => {
          const ground = index % 2 === 0 ? light : dark;
          return (
            <li key={asset.id} {...is("asset", asset.id)} style={{ backgroundColor: ground, color: ground.startsWith("#") ? inkOn(ground) : undefined }}>
              <img src={fullOf(asset.data) ?? ""} alt={asset.data.name} draggable={false} />
              {!readOnly && (
                <MenuButton
                  label={`More for ${asset.data.name}`}
                  icon={<Ellipsis />}
                  align="end"
                  items={[
                    ...(index === 0 ? [] : [{ id: "master", label: "Make it the master", onSelect: () => write("Choose the master logo", { logoAssetIds: [...new Set([asset.id, ...ids])] }) }]),
                    { id: "remove", label: "Take it out", onSelect: () => write("Take out a logo", { logoAssetIds: ids.filter((id) => id !== asset.id) }) },
                  ]}
                />
              )}
            </li>
          );
        })}
      </ul>
      <footer>
        {files.map(({ id, data }) => (
          <a key={id} className="link" href={`${fullOf(data)}?name=${encodeURIComponent(data.name)}`} download>
            {data.name}
          </a>
        ))}
        {!readOnly && <AddFile label="Add a logo" chosen={ids} onAdd={add} />}
      </footer>
    </section>
  );
}
