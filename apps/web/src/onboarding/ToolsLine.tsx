import { sizeText } from "../media/formats";
import type { ToolEntry, ToolsState } from "../protocol/tools";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";
import { only, ToolsChoice } from "./ToolsChoice";

/** What goes on in the background, under every step. No step ever waits for it. */
export function ToolsLine() {
  const state = useSelect((store) => store.tools.now);
  // An older studio has none to choose from.
  if (!state) return null;
  const open = chosenOf(state).filter(({ installed }) => !installed);
  return (
    <section className="welcome-tools" aria-label="On this computer">
      {!state.decided ? (
        <ToolsChoice state={state} />
      ) : open.length > 0 ? (
        <ul>
          {open.map((entry) => (
            <Line key={entry.id} entry={entry} />
          ))}
        </ul>
      ) : (
        <p>{state.selection.tts === "none" ? "Rough cuts play without a voice. Settings has the local models whenever you want them." : "Everything your film needs is on this computer."}</p>
      )}
    </section>
  );
}

/** The entries that the choice comes down to, with what they need, and whatever else is on its way. */
function chosenOf({ entries, selection, wanted }: ToolsState): ToolEntry[] {
  const isPicked = ({ id, kind, recommended }: ToolEntry): boolean =>
    kind === "tts" || kind === "stt" ? selection[kind] === id || (selection[kind] === "recommended" && recommended) : kind === "tool" && recommended;
  const picked = entries.filter(isPicked);
  return entries.filter((entry) => picked.includes(entry) || wanted.includes(entry.id) || picked.some(({ requires }) => requires.includes(entry.id)));
}

function Line({ entry }: { entry: ToolEntry }) {
  const { tools } = useStore();
  const { id, name, sizeBytes, status } = entry;
  const isGoing = status === "queued" || status === "downloading";
  const get = () => void tools.install({ ids: [id] });
  return (
    <li>
      <strong>{name}</strong>
      <span className="data">{words(entry)}</span>
      {status === "downloading" && <progress aria-label={`Downloading ${name}`} {...(entry.totalBytes ? { value: entry.doneBytes ?? 0, max: entry.totalBytes } : {})} />}
      {status === "error" && (
        <span className="welcome-problem" role="status">
          {entry.error}
        </span>
      )}
      {isGoing ? (
        // What has come so far is kept, so the next try goes on from there.
        <Button look="quiet" aria-label={`Pause ${name}`} onClick={() => void tools.cancel(id)} {...only(`Stops the download of ${name}`)}>
          Pause
        </Button>
      ) : (
        <Button look="quiet" aria-label={`${status === "error" ? "Try again to download" : "Download"} ${name}, ${sizeText(sizeBytes)}`} onClick={get} {...only(`Downloads ${name} to this computer`)}>
          {status === "error" ? "Try again" : "Download"}
        </Button>
      )}
    </li>
  );
}

/** "120 MB of 333 MB, 36%" */
function words(entry: ToolEntry): string {
  const { sizeBytes, status } = entry;
  if (status === "queued") return `${sizeText(sizeBytes)}, waiting`;
  if (status !== "downloading") return sizeText(sizeBytes);
  const { doneBytes: done = 0, totalBytes: total } = entry;
  if (!total) return done > 0 ? `${sizeText(done)} so far` : "Starting";
  // It is checked and put in its place after the last byte, so it isn't done yet.
  if (done >= total) return `${sizeText(total)}, checking it`;
  return `${sizeText(done)} of ${sizeText(total)}, ${Math.floor((done / total) * 100)}%`;
}
