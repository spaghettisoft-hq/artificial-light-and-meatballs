import { useEffect, useRef } from "react";
import { shapeOf, speaker } from "../media";
import { useShared } from "../motion";
import { useCommands } from "../shell/commands";
import { useEntity } from "../store";
import { IconButton } from "../ui";
import { X } from "../ui/icons";
import { Details } from "./Details";
import { Exhibit } from "./Exhibit";
import { RIGHTS, type Rights } from "./rights";

type ViewerProps = {
  id: string;
  /** Where it is among the files on the wall, from 1, or 0 when it is not there. */
  place: { at: number; of: number };
  onStep: (by: 1 | -1) => void;
  onClose: () => void;
  onRights: (rights: Rights) => void;
  onDelete: () => void;
};

/** One file, large. It grows out of its tile, and the arrow keys walk through the rest of the wall. */
export function Viewer({ id, place, onStep, onClose, onRights, onDelete }: ViewerProps) {
  const asset = useEntity("asset", id);
  const layer = useRef<HTMLElement>(null);
  const share = useShared(`asset:${id}`, asset ? shapeOf(asset.data) : 1);
  useCommands([
    { id: "preview-next", title: "Next file", group: "Preview", keys: ["arrowright", "arrowdown"], keyOnly: true, run: () => onStep(1) },
    { id: "preview-back", title: "File before", group: "Preview", keys: ["arrowleft", "arrowup"], keyOnly: true, run: () => onStep(-1) },
    { id: "preview-close", title: "Close the preview", group: "Preview", keys: ["escape", "space"], keyOnly: true, run: onClose },
    ...RIGHTS.map(({ value, label }, index) => ({
      id: `preview-${value}`,
      title: `Mark it ${label.toLowerCase()}`,
      group: "Preview",
      keys: String(index + 1),
      keyOnly: true,
      run: () => onRights(value),
    })),
  ]);
  useEffect(() => layer.current?.focus({ preventScroll: true }), []);
  useEffect(() => () => speaker.stop(), []);
  if (!asset) return null;
  return (
    <section className="viewer" ref={layer} tabIndex={-1} aria-label={asset.data.name}>
      <div className="viewer-stage" data-media={asset.data.media}>
        <div className="exhibit" ref={share}>
          <Exhibit asset={asset} />
        </div>
      </div>
      <aside className="viewer-side">
        <div className="viewer-top">
          <span className="data">{place.at > 0 && `${place.at.toLocaleString("en")} of ${place.of.toLocaleString("en")}`}</span>
          <IconButton label="Close" keys="escape" icon={<X />} onClick={onClose} />
        </div>
        <Details asset={asset} onRights={onRights} onDelete={onDelete} />
      </aside>
    </section>
  );
}
