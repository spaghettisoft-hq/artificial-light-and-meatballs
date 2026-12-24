import type { EntityOf } from "../protocol";
import { go, pageHref } from "../shell/router";
import { useStore } from "../store";
import { MenuButton, type MenuItem } from "../ui";
import { Ellipsis } from "../ui/icons";
import { withPhoto } from "./sheet";
import { useInLook } from "./in-look";

/** What else can be done with one picture of somebody. */
export function PictureMenu({ character: { id, data }, asset, out }: { character: EntityOf<"character">; asset: EntityOf<"asset">; out: MenuItem }) {
  const store = useStore();
  const inLook = useInLook(id);
  const { referenceAssetIds } = data;
  const isPhoto = asset.data.photoOfPerson === true;
  const { media } = asset.data;
  const mark = () =>
    store.change(isPhoto ? "Not a photo of a person" : "Mark a photo of a person", (tx) => {
      if (!isPhoto) tx.patch("character", id, inLook(withPhoto(data, asset.id)));
      tx.patch("asset", asset.id, { photoOfPerson: isPhoto ? null : true });
    });
  const lead = () => store.change("Choose a portrait", (tx) => tx.patch("character", id, inLook({ referenceAssetIds: [...new Set([asset.id, ...referenceAssetIds])] })));
  return (
    <MenuButton
      label={`More for ${asset.data.name}`}
      icon={<Ellipsis />}
      items={[
        ...(referenceAssetIds[0] === asset.id || media === "audio" ? [] : [{ id: "lead", label: "Make it the portrait", onSelect: lead }]),
        ...(media === "image" ? [{ id: "photo", label: "A photo of a real person", checked: isPhoto, toggles: true, onSelect: mark }] : []),
        { id: "open", label: "Open in the library", onSelect: () => go(pageHref("library", asset.id)) },
        out,
      ]}
    />
  );
}
