import { bareName } from "../media";
import { type Incoming, useStore } from "../store";
import { Button, IconButton } from "../ui";
import { FileText, Music, X } from "../ui/icons";
import type { Box } from "./layout";

const PHASES: Record<Incoming["phase"], string> = {
  waiting: "Waiting",
  asking: "",
  reading: "Reading",
  sending: "Adding",
  arriving: "Nearly there",
};

/** A file on its way in, where it will stay. The line under it is its progress. */
export function IncomingTile({ incoming, box }: { incoming: Incoming; box: Box }) {
  const { uploads } = useStore();
  const { id, name, mime, phase, fraction, picture, silentOnly } = incoming;
  const offersSound = silentOnly && phase !== "arriving";
  const percent = Math.round(fraction * 100);
  return (
    <li className="tile" data-tile={id} data-incoming={phase} style={{ left: box.x, top: box.y, width: box.width }}>
      <div className="tile-picture" style={{ height: box.height }}>
        {mime.startsWith("image/") ? (
          <img src={picture} alt="" />
        ) : mime.startsWith("video/") ? (
          <video src={`${picture}#t=0.1`} muted playsInline preload="metadata" />
        ) : (
          <span className="tile-paper">{mime.startsWith("audio/") ? <Music /> : <FileText />}</span>
        )}
      </div>
      <i
        className="tile-progress"
        role="progressbar"
        aria-label={`Adding ${name}`}
        aria-valuenow={percent}
        style={{ transform: `scaleX(${phase === "sending" || phase === "arriving" ? fraction : 0})` }}
      />
      <div className="tile-caption">
        <span className="tile-name">{bareName(name)}</span>
        {offersSound ? (
          <p>
            <span>Sound comes off</span>
            <Button look="quiet" className="tile-keep" onClick={() => uploads.keepSound(id)}>
              Keep it
            </Button>
          </p>
        ) : (
          <p>
            <span>{PHASES[phase] || "Adding"}</span>
            {phase === "sending" && <span className="data">{percent}%</span>}
          </p>
        )}
      </div>
      {phase !== "arriving" && <IconButton className="tile-cancel" label={`Do not add ${name}`} icon={<X />} onClick={() => uploads.cancel(id)} />}
    </li>
  );
}
