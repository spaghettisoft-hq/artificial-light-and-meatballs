import { useSelect } from "../store";
import type { Locked } from "./locked";
import { modelNamed } from "./models/models";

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

function LockedPrompt({ locked: { name, recipe, times }, isOnly }: { locked: Locked; isOnly: boolean }) {
  const pictures = useSelect((store) => recipe.referenceAssetIds.map((id) => store.get("asset", id)?.data.name ?? "a file").join(", "));
  const many = recipe.referenceAssetIds.length;
  return (
    <details open={isOnly}>
      <summary>
        {name}
        {times > 1 && `, ${times} times`}
      </summary>
      <p className="approve-prompt" translate="no">{recipe.prompt}</p>
      <p>
        <span className="data">{[modelNamed(recipe.model)?.name ?? recipe.model, ...settingsIn(recipe.params)].join(" · ")}</span>
        {many > 0 && <> {`With ${many} ${many === 1 ? "file" : "files"}: ${pictures}.`}</>}
      </p>
    </details>
  );
}

/** "duration 5". What each picture is for is no setting, and the pictures have their names. */
const settingsIn = (params: Readonly<Record<string, unknown>>): string[] =>
  Object.entries(params).flatMap(([key, value]) => (["string", "number", "boolean"].includes(typeof value) ? [`${key.replaceAll("_", " ")} ${String(value)}`] : []));
