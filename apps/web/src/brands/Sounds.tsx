import { bareName, fullOf, lengthText, speaker, usePlaying, Wave } from "../media";
import type { EntityOf } from "../protocol";
import { useSelect } from "../store";
import { IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Pause, Play, X } from "../ui/icons";
import { AddFile } from "./AddFile";
import type { KitProps } from "./Kit";
import { is } from "../ui/is";

/** The sounds that mean this brand. */
export function Sounds({ kit, readOnly, write }: KitProps) {
  const ids = kit.data.sonicAssetIds;
  const sounds = useSelect((store) => ids.flatMap((id) => store.get("asset", id) ?? []));
  return (
    <section className="kit-sounds" aria-labelledby="kit-sounds">
      <h2 id="kit-sounds">Sound</h2>
      <ul>
        {sounds.map((sound) => (
          <li key={sound.id} {...is("asset", sound.id)}>
            <Mark sound={sound} />
            {!readOnly && <IconButton label={`Take out ${sound.data.name}`} icon={<X />} onClick={() => write("Take out a sound", { sonicAssetIds: ids.filter((id) => id !== sound.id) })} />}
          </li>
        ))}
      </ul>
      {!readOnly && <AddFile label="Add a sound" media="audio" chosen={ids} onAdd={(id) => write("Add a sound", { sonicAssetIds: [...ids, id] })} />}
    </section>
  );
}

function Mark({ sound: { id, data } }: { sound: EntityOf<"asset"> }) {
  const playing = usePlaying(id);
  const isOn = playing !== null && !playing.paused;
  const source = fullOf(data);
  return (
    <BareButton type="button" className="sound-mark" data-playing={isOn ? "" : undefined} aria-label={`Play ${data.name}`} onClick={() => source && speaker.toggle(id, source)}>
      <span className="sound-play">{isOn ? <Pause /> : <Play />}</span>
      <span className="sound-wave">
        <Wave id={id} peaks={data.derived.peaks} />
      </span>
      <b>{bareName(data.name)}</b>
      <span className="data">{lengthText(data)}</span>
    </BareButton>
  );
}
