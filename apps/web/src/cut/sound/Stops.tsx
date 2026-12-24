import type { Mix } from "../../protocol";
import { useCommands } from "../../shell/commands";
import { Button, formatTimecode, IconButton } from "../../ui";
import { BareButton } from "../../ui/Button";
import { X } from "../../ui/icons";
import type { Desk } from "../desk";
import { addStop, setStops } from "../edit/mix";

/** Where the music stops dead. The same places are on the strip, and there they can be dragged. */
export function Stops({ desk, mix }: { desk: Desk; mix: Mix }) {
  const { stops = [] } = mix;
  const { fps } = desk;
  const stopHere = () => {
    const { frame } = desk.player;
    desk.change("Stop the music", (edit) => addStop(edit, frame, fps), frame);
  };
  useCommands([{ id: "stop-music", title: "Stop the music here", group: "Listening", keys: "h", words: "hush silence dead", run: stopHere }]);
  return (
    <section className="stops" aria-label="Where the music stops">
      <Button look="quiet" keys="h" onClick={stopHere}>
        Stop the music here
      </Button>
      {stops.length > 0 && (
        <ul>
          {stops.map(({ at, frames }) => (
            <li key={at}>
              <BareButton type="button" className="data" onClick={() => desk.player.playFrom(at)}>
                {formatTimecode(at, fps)}
              </BareButton>
              <span>for {(frames / fps).toFixed(1)}s</span>
              <IconButton label={`Let the music play at ${formatTimecode(at, fps)}`} icon={<X />} onClick={() => desk.change("Let the music play on", (edit) => setStops(edit, stops.filter((stop) => stop.at !== at)))} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
