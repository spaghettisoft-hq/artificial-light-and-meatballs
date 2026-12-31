import { addToCast } from "../cast/casting";
import { uncastIn } from "../cast/parts";
import { useSelect, useStore } from "../store";
import { EditableText } from "../shell/EditableText";
import type { Shot } from "../story/read";
import { addedWords, lookWords, type PromptGroup, wordsFromBoard } from "./prompt";
import { Button } from "../ui";
import { coveredBeats, promptSource } from "./read";
import { clipSource, clipWords, modelFor } from "./recipe";
import { PromptLength } from "./PromptLength";
import { Rewordings } from "./Rewordings";
import type { Reworded } from "./sanitize";

/**
 * Exactly what the model will be told. His part is written for him from the board until he types over it.
 * What ALM adds, such as his notes on the cast, is shown after it and says where to change it.
 */
export function PromptField({ shot, name }: { shot: Shot; name: string }) {
  const store = useStore();
  const uncast = useSelect((each) => uncastIn(each, coveredBeats(each, shot)).join("\n"));
  const board = useSelect((each) => wordsFromBoard(promptSource(each, shot)));
  const added = useSelect((each) => JSON.stringify([...lookWords(clipSource(each, shot)), ...addedWords(clipSource(each, shot))]));
  const outgoing = JSON.parse(useSelect((each) => JSON.stringify(clipWords(each, shot)))) as { prompt: string; changes: Reworded[] };
  const isVideo = useSelect((each) => modelFor(each, shot).model.makes === "video");
  return (
    <div className="prompt">
      <EditableText kind="shot" id={shot.id} field="prompt" label={`Prompt for ${name}`} start={board} placeholder="What happens in this shot" multiline />
      <EditableText kind="shot" id={shot.id} field="camera" label={`Camera for ${name}`} placeholder="How we see it, such as close on her hands" />
      {(JSON.parse(added) as PromptGroup[]).map(({ id, label, href, text }) => (
        <p key={id} className="prompt-added">
          {href ? <a href={href}>{label}</a> : <b>{label}</b>} {withoutName(text, label)}
        </p>
      ))}
      {isVideo && <PromptLength prompt={outgoing.prompt} />}
      <Rewordings changes={outgoing.changes} />
      {uncast && uncast.split("\n").map((who) => (
        <p key={who} className="prompt-added">
          <b>{who}</b> could look like anyone. <Button look="quiet" onClick={() => addToCast(store, who)}>Cast {who}</Button>
        </p>
      ))}
    </div>
  );
}

/** The dossier's words start with the name, and the label just said it. */
const withoutName = (text: string, label: string): string => (text.startsWith(`${label}. `) ? text.slice(label.length + 2) : text);
