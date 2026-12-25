import { memo, useState } from "react";
import { bareName, fullOf, lengthText, posterOf, stripFrame, typeText, usePlaying, Wave } from "../media";
import { formatTimecode, StatusWord } from "../ui";
import { BareButton } from "../ui/Button";
import { FileText, Pause, Play } from "../ui/icons";
import type { DataOf } from "../protocol";
import { useEntity, useStore } from "../store";
import type { Box } from "./layout";
import { rightsLabel } from "./rights";
import { is, opens } from "../ui/is";

/** What a tile can ask of the page. The same object for the life of the page, so tiles never render for it. */
export type TileActions = {
  open: (id: string) => void;
  /** A press on the picture, which means different things while selecting. */
  press: (id: string, event: React.MouseEvent) => void;
  toggle: (id: string, through: boolean) => void;
  rights: (id: string, anchor: HTMLElement) => void;
  drag: (id: string, event: React.DragEvent) => void;
  focus: (id: string) => void;
};

type TileProps = { id: string; box: Box; selected: boolean; current: boolean; actions: TileActions };

/** One file. The picture is whole and clear, and its words are under it. */
export const Tile = memo(function Tile({ id, box, selected, current, actions }: TileProps) {
  const asset = useEntity("asset", id);
  /** How far along the clip the pointer is, or null. */
  const [spot, setSpot] = useState<number | null>(null);
  const playing = usePlaying(id);
  if (!asset) return null;
  const { data } = asset;
  const scrubbable = data.media === "video" && data.derived.strip !== undefined;
  const at = spot !== null && data.frames && data.fps ? formatTimecode(spot * data.frames, data.fps) : null;
  const length = at ?? (lengthText(data) || (data.media === "document" ? typeText(data) : ""));
  return (
    <li
      className="tile"
      data-tile={id}
      {...is("asset", id)}
      data-selected={selected ? "" : undefined}
      style={{ left: box.x, top: box.y, width: box.width }}
      draggable
      onDragStart={(event) => actions.drag(id, event)}
    >
      <BareButton
        type="button"
        className="tile-picture"
        {...opens(data.media === "audio" ? "Plays it" : "Opens it large")}
        data-media={data.media}
        data-playing={playing && !playing.paused ? "" : undefined}
        style={{ height: box.height }}
        aria-label={data.media === "audio" ? `Play ${data.name}` : `Open ${data.name}`}
        tabIndex={current ? 0 : -1}
        onFocus={() => actions.focus(id)}
        onClick={(event) => actions.press(id, event)}
        onPointerMove={(event) => {
          if (!scrubbable || event.pointerType !== "mouse") return;
          const { left, width } = event.currentTarget.getBoundingClientRect();
          setSpot(Math.max(0, Math.min(0.9999, (event.clientX - left) / width)));
        }}
        onPointerLeave={() => setSpot(null)}
      >
        <TilePicture id={id} data={data} spot={spot} />
      </BareButton>
      <i className="tile-spot" style={{ transform: `scaleX(${spot ?? 0})` }} />
      <div className="tile-caption">
        <input
          type="checkbox"
          className="tile-check"
          aria-label={`Select ${data.name}`}
          checked={selected}
          onChange={() => undefined}
          onClick={(event) => actions.toggle(id, event.shiftKey)}
        />
        <BareButton type="button" className="tile-name" tabIndex={-1} title={data.name} onClick={() => actions.open(id)}>
          {bareName(data.name)}
        </BareButton>
        <p>
          {length && <span className="data">{length}</span>}
          <BareButton type="button" className="tile-rights" tabIndex={-1} aria-label={`Rights for ${data.name}: ${rightsLabel(data.rights)}`} onClick={(event) => actions.rights(id, event.currentTarget)}>
            <StatusWord status={rightsLabel(data.rights)} />
          </BareButton>
        </p>
      </div>
    </li>
  );
});

function TilePicture({ id, data, spot }: { id: string; data: DataOf<"asset">; spot: number | null }) {
  const store = useStore();
  const playing = usePlaying(id);
  const poster = posterOf(data);
  const strip = spot === null ? null : stripFrame(data, spot);
  if (data.media === "audio") {
    return (
      <>
        <span className="tile-play">{playing && !playing.paused ? <Pause /> : <Play />}</span>
        <Wave id={id} peaks={data.derived.peaks} />
      </>
    );
  }
  if (data.media === "document") {
    return (
      <span className="tile-paper">
        <FileText />
        <b>{typeText(data)}</b>
      </span>
    );
  }
  if (poster) {
    return (
      <>
        <img src={poster} alt="" draggable={false} decoding="async" />
        {strip && <span className="tile-strip" style={strip} />}
      </>
    );
  }
  // The studio has not made its small copies yet.
  const local = store.uploads.localPicture(id);
  const source = local ?? fullOf(data);
  if (!source) return <span className="tile-wait">Taking the sound out</span>;
  return <video src={`${source}#t=0.1`} muted playsInline preload="metadata" />;
}
