import { useCallback, useRef, useState } from "react";
import { Picker } from "../library/Picker";
import { type Drop, fullOf, posterOf, shapeOf, speaker, stillOf, useDropTarget, usePlaying, Wave } from "../media";
import { useShared } from "../motion";
import type { EntityOf } from "../protocol";
import { go, pageHref } from "../shell/router";
import { losesSound, useIncoming, useSelect, useStore } from "../store";
import { IconButton, MenuButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Ellipsis, Plus, Warehouse } from "../ui/icons";

/** What a set looks like: one large picture, and the rest in a row under it. Bare, it has no room for a picture that isn't there. */
export function References({ owner, isBare = false }: { owner: EntityOf<"set">; isBare?: boolean }) {
  const store = useStore();
  const { id, kind, data } = owner;
  const ids = data.referenceAssetIds;
  const assets = useSelect((each) => ids.map((ref) => each.get("asset", ref)).filter((asset) => asset !== undefined));
  const [looking, setLooking] = useState<string | null>(null);
  const pictures = assets.filter((asset) => posterOf(asset.data));
  const lead = pictures.find((asset) => asset.id === looking) ?? pictures[0];
  const share = useShared(`${kind}:${id}`, lead ? shapeOf(lead.data) : 16 / 9);
  const [adding, setAdding] = useState(false);
  const plus = useRef<HTMLButtonElement>(null);
  const arriving = useIncoming().filter(({ goal }) => goal.to === "entity" && goal.id === id);
  const goal = { to: "entity", kind, id } as const;
  // Every film of ours may use somebody who is in no film, so their pictures are ours.

  const write = (label: string, next: readonly string[]) => store.change(label, (tx) => tx.patch(kind, id, { referenceAssetIds: [...new Set(next)] }));
  const take = ({ files, carried }: Drop) => {
    if (carried?.kind === "asset") write("Add references", [...ids, ...carried.ids]);
    for (const file of files) void store.uploads.add([file], { projectId: owner.projectId, silentOnly: losesSound(file, undefined), goal });
  };
  const { over, target } = useDropTarget(take);

  return (
    <div className="set-references" data-over={over ? "" : undefined} {...target}>
      {(lead || !isBare) && (
        <div className="references-lead" ref={share}>
          {lead ? <img src={stillOf(lead.data) ?? ""} alt={`${data.name}, ${lead.data.name}`} /> : <Warehouse />}
        </div>
      )}
      <ul className="references-row">
        {assets.map((asset) => (
          <li key={asset.id} data-lead={asset === lead ? "" : undefined}>
            {asset.data.media === "audio" ? (
              <SoundReference asset={asset} />
            ) : (
              <BareButton type="button" aria-label={`Look at ${asset.data.name}`} aria-pressed={asset === lead} onClick={() => setLooking(asset.id)}>
                <img src={posterOf(asset.data) ?? ""} alt="" draggable={false} />
              </BareButton>
            )}
            <MenuButton
              label={`More for ${asset.data.name}`}
              icon={<Ellipsis />}
              items={[
                ...(asset.data.media !== "audio" && ids[0] !== asset.id
                  ? [{ id: "lead", label: "Make it the portrait", onSelect: () => write("Choose a portrait", [asset.id, ...ids]) }]
                  : []),
                { id: "open", label: "Open in the library", onSelect: () => go(pageHref("library", asset.id)) },
                { id: "remove", label: "Take it out", onSelect: () => write("Take out a reference", ids.filter((each) => each !== asset.id)) },
              ]}
            />
          </li>
        ))}
        {arriving.map(({ id: key, picture, mime, name, fraction }) => (
          <li key={key} data-arriving="" aria-label={`Adding ${name}`}>
            {mime.startsWith("image/") && <img src={picture} alt="" />}
            <i style={{ transform: `scaleX(${fraction})` }} />
          </li>
        ))}
        <li>
          <IconButton ref={plus} className="references-add" label={isBare ? "Put in a picture of your own" : "Add a reference"} icon={<Plus />} aria-expanded={adding} onClick={() => setAdding((was) => !was)} />
        </li>
      </ul>
      <Picker
        open={adding}
        onClose={useCallback(() => setAdding(false), [])}
        anchor={plus}
        label="Add a reference"
        kinds={["asset"]}
        projectId={owner.projectId}
        chosen={ids}
        goal={goal}
        onPick={({ ids: [picked] }) => {
          if (!picked) return;
          const known = ids.includes(picked);
          write(known ? "Take out a reference" : "Add a reference", known ? ids.filter((each) => each !== picked) : [...ids, picked]);
        }}
      />
    </div>
  );
}

function SoundReference({ asset: { id, data } }: { asset: EntityOf<"asset"> }) {
  const playing = usePlaying(id);
  const source = fullOf(data);
  return (
    <BareButton
      type="button"
      className="references-sound"
      data-playing={playing && !playing.paused ? "" : undefined}
      aria-label={`Play ${data.name}`}
      onClick={() => source && speaker.toggle(id, source)}
    >
      <Wave id={id} peaks={data.derived.peaks} />
    </BareButton>
  );
}
