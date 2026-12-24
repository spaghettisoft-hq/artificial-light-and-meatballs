import { hrefOfVersion, type Product } from "../products/products";
import type { EntityOf } from "../protocol";
import { go } from "../shell/router";
import { useSelect, useStore } from "../store";
import { MenuButton } from "../ui";
import { ChevronDown, Ellipsis } from "../ui/icons";
import { pinnedTo } from "./versions";

/** Which version he looks at, and the way to the others. With one there is nothing to choose. */
export function VersionMenu({ product, kit: { id, data } }: { product: Product; kit: EntityOf<"brand"> }) {
  const store = useStore();
  const { versions } = product;
  // A film still needs this version, so it cannot go.
  const pinned = useSelect((each) => pinnedTo(each, id).length > 0);
  if (versions.length < 2) return null;
  return (
    <div className="kit-version">
      <MenuButton
        label={`Version ${data.version}. See other versions`}
        icon={
          <span>
            Version {data.version}
            <ChevronDown />
          </span>
        }
        align="end"
        items={versions.map((each) => ({
          id: each.id,
          label: `Version ${each.data.version}`,
          checked: each.id === id,
          onSelect: () => go(hrefOfVersion(product, each)),
        }))}
      />
      {!pinned && (
        <MenuButton
          label="More for this version"
          icon={<Ellipsis />}
          align="end"
          items={[
            {
              id: "delete",
              label: `Delete version ${data.version}`,
              danger: true,
              onSelect: () => {
                store.change(`Delete version ${data.version} of ${data.name}`, (tx) => tx.delete(id));
                store.say(`Version ${data.version} of ${data.name} is deleted.`);
              },
            },
          ]}
        />
      )}
    </div>
  );
}
