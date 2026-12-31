import { same, useSelect } from "../store";
import type { Locked } from "./locked";
import { modelNamed } from "./models/models";
import { clipWords, outboundOf } from "./recipe";
import { SentFiles } from "./SentFiles";
import { PromptLength } from "./PromptLength";
import { Rewordings } from "./Rewordings";

/** The prompt, the settings and the pictures of everything that is about to be bought. One is open, and of several each opens by itself. */
export function LockedPrompts({ locked }: { locked: readonly Locked[] }) {
  if (locked.length === 0) return null;
  return (
    <section className="approve-locked" aria-label="Exactly what is sent">
      <h3>Exactly what is sent</h3>
      <ul>
        {locked.map((one) => (
          <li key={one.id}>
            <LockedPrompt locked={one} isOnly={locked.length === 1} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function LockedPrompt({ locked: { name, recipe, times, shotId, hashes }, isOnly }: { locked: Locked; isOnly: boolean }) {
  const files = useSelect((store) => outboundOf(store, recipe), same);
  // Only while the shot still says what was priced. The words above are what counts.
  const changes = useSelect((store) => {
    const shot = store.get("shot", shotId);
    const words = shot && clipWords(store, shot);
    return words?.prompt === recipe.prompt ? words.changes : [];
  }, same);
  return (
    <details open={isOnly}>
      <summary>
        {name}
        {times > 1 && `, ${times} times`}
      </summary>
      <p className="approve-prompt" translate="no">{recipe.prompt}</p>
      {modelNamed(recipe.model)?.makes === "video" && <PromptLength prompt={recipe.prompt} />}
      <Rewordings changes={changes} />
      <p>
        <span className="data">{[modelNamed(recipe.model)?.name ?? recipe.model, ...settingsIn(recipe.params)].join(" · ")}</span>
      </p>
      <SentFiles files={files} hashes={hashes} />
    </details>
  );
}

/** "duration 5". What each file is for is no setting, and is said beside the file. */
const settingsIn = (params: Readonly<Record<string, unknown>>): string[] =>
  Object.entries(params).flatMap(([key, value]) => (["string", "number", "boolean"].includes(typeof value) ? [`${key.replaceAll("_", " ")} ${String(value)}`] : []));
