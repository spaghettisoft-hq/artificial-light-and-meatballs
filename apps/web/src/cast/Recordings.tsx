import type { EntityOf } from "../protocol";
import { useIncoming, useSelect, useStore } from "../store";
import { PictureMenu } from "./PictureMenu";
import { SampleButton } from "./SampleButton";

/** Sounds of somebody that he added, for what their voice should be like. */
export const soundsOf = (get: (id: string) => EntityOf<"asset"> | undefined, { data }: EntityOf<"character">): EntityOf<"asset">[] =>
  data.referenceAssetIds.flatMap((id) => get(id) ?? []).filter((asset) => asset.data.media === "audio");

export function Recordings({ character }: { character: EntityOf<"character"> }) {
  const store = useStore();
  const { id, data } = character;
  const sounds = useSelect((each) => soundsOf((ref) => each.get("asset", ref), character));
  const arriving = useIncoming().filter(({ goal, mime }) => goal.to === "entity" && goal.id === id && mime.startsWith("audio/"));
  if (sounds.length + arriving.length === 0) return null;
  const takeOut = (sound: string) =>
    store.change("Take out a recording", (tx) => tx.patch("character", id, { referenceAssetIds: data.referenceAssetIds.filter((each) => each !== sound) }));
  return (
    <section className="sheet-recordings">
      <h3>Recordings of them</h3>
      <ul>
        {sounds.map((asset) => (
          <li key={asset.id}>
            <SampleButton label={`Hear ${asset.data.name}`} sample={asset} />
            <span>{asset.data.name}</span>
            <PictureMenu character={character} asset={asset} out={{ id: "out", label: "Take it out", onSelect: () => takeOut(asset.id) }} />
          </li>
        ))}
        {arriving.map((each) => (
          <li key={each.id}>
            <span>Adding {each.name}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
