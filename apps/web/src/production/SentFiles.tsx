import "./sent.css";
import { useSelect } from "../store";
import type { Shot } from "../story/read";
import { Film, Volume2 } from "../ui/icons";
import { roleLabel } from "./models/models";
import { clipsLeftOut, modelFor, outboundOf, type Outbound, recipeNow } from "./recipe";

/** The files that go out with a prompt, in their order, each with what it is for. */
export function SentFiles({ files }: { files: readonly Outbound[] }) {
  if (files.length === 0) return null;
  return (
    <ol className="sent-files" aria-label="Files that go with it">
      {files.map(({ id, role, name, poster }, index) => (
        <li key={`${id}-${index}`}>
          <span className="sent-picture">{poster ? <img src={poster} alt="" draggable={false} /> : role === "audio_references" ? <Volume2 /> : <Film />}</span>
          <span className="sent-words">
            <b>{roleLabel(role)}</b> <span>{name}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** What goes out with the prompt of a shot as it is now, and which of his clips stay here. */
export function ShotFiles({ shot }: { shot: Shot }) {
  const files = JSON.parse(useSelect((store) => JSON.stringify(outboundOf(store, recipeNow(store, shot), shot)))) as Outbound[];
  const leftOut = useSelect((store) => clipsLeftOut(store, shot).join(", "));
  const model = useSelect((store) => modelFor(store, shot).model.name);
  return (
    <div className="sent">
      <h3>{files.length > 0 ? "Goes with the prompt, in this order" : "Only the prompt goes out"}</h3>
      <SentFiles files={files} />
      {leftOut && <p>Not sent, because {model} can’t use it here: {leftOut}.</p>}
    </div>
  );
}
