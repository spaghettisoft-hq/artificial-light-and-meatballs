import { posterOf } from "../media";
import type { EntityOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { drawerName, isFreeDrawer } from "../protocol/providers";
import { useSelect, useStore } from "../store";
import { MenuButton } from "../ui";
import { Ellipsis } from "../ui/icons";
import { Part } from "./Part";
import { useInLook } from "./in-look";

type Character = EntityOf<"character">;
type Recipe = NonNullable<Character["data"]["recipes"]>[number];

/** What has worked: the words, the pictures in order, the settings, and the take that proves it. */
export function Recipes({ character }: { character: Character }) {
  const { recipes = [] } = character.data;
  if (recipes.length === 0) return null;
  return (
    <Part title="How to get them right">
      <div className="sheet-recipes">
        {recipes.map((recipe) => (
          <OneRecipe key={recipe.id} character={character} recipe={recipe} />
        ))}
      </div>
    </Part>
  );
}

function OneRecipe({ character: { id, data }, recipe }: { character: Character; recipe: Recipe }) {
  const store = useStore();
  const inLook = useInLook(id);
  const { provider, model, words, params, referenceAssetIds, proofAssetId } = recipe;
  const name = isFreeDrawer(provider) ? drawerName(provider) : model;
  const proof = useSelect((each) => each.get("asset", proofAssetId));
  const pictures = useSelect((each) => referenceAssetIds.flatMap((ref) => each.get("asset", ref) ?? []));
  const write = (label: string, change: (one: Recipe) => Recipe[]) =>
    store.change(label, (tx) => tx.patch("character", id, inLook({ recipes: (data.recipes ?? []).flatMap((each) => (each.id === recipe.id ? change(each) : [each])) })));
  // What ALM found out by itself says how it went, and has no settings.
  const { holds, of, ...others } = params;
  const isTried = typeof holds === "number" && typeof of === "number";
  const settings = Object.entries(others).map(([name, value]) => `${name.replace(/([A-Z])/g, " $1").replace(/_/g, " ").toLowerCase()} ${String(value)}`);
  return (
    <article>
      {proof && (
        <figure>
          <img src={posterOf(proof.data) ?? ""} alt={`Made with ${name}`} loading="lazy" />
        </figure>
      )}
      <header>
        <h3>{name}</h3>
        <MenuButton label={`More for ${name}`} icon={<Ellipsis />} items={[{ id: "out", label: "Take it out", onSelect: () => write("Take out what worked", () => []) }]} />
      </header>
      {isTried && <p>{holds === of ? "It was them in both test scenes." : `It was them in ${holds} of ${of} test scenes.`}</p>}
      <details>
        <summary>The words that get them right</summary>
        <DraftText name={`recipe.${recipe.id}`} label={`Words for ${name}`} value={words} onFinish={(text) => write("Change the words", (one) => [{ ...one, words: text }])} />
      </details>
      {pictures.length > 0 && (
        <ol aria-label="Pictures, in the order they go">
          {pictures.map((asset) => (
            <li key={asset.id}>
              <img src={posterOf(asset.data) ?? ""} alt={asset.data.name} loading="lazy" />
            </li>
          ))}
        </ol>
      )}
      {settings.length > 0 && <p className="data">{settings.join("  ·  ")}</p>}
    </article>
  );
}
