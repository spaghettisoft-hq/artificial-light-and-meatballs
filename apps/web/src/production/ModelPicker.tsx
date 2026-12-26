import { useRef, useState } from "react";
import { PROVIDERS } from "../protocol/providers";
import { score } from "../shell/match";
import { useSelect, useStore } from "../store";
import type { Shot } from "../story/read";
import { Popover } from "../ui";
import { BareButton } from "../ui/Button";
import { ChevronDown, Search } from "../ui/icons";
import { elsewhere, fullName, missingFor, type Model, models } from "./models/models";
import { clipMaterials } from "./follow";
import { modelFor, suggested } from "./recipe";

/** The ones that earned their place come first, and then what the other providers have. */
const curated = [...models.filter(({ good }) => good), ...elsewhere];
const everybody = [...models, ...elsewhere];
/** What a film in the Private workspace is made with stays on this computer, so nobody else is offered for it. */
const isHere = ({ provider }: Model): boolean => PROVIDERS.get(provider)?.isLocal === true;

/** Which model makes a shot, and why. The good ones have a sentence each, and the rest are a search away. */
export function ModelPicker({ shot }: { shot: Shot }) {
  const store = useStore();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const { model, why } = modelFor(store, shot);
  const choose = (chosen: Model) => {
    const isSuggested = suggested(store, shot).model.id === chosen.id;
    store.change("Choose a model", (tx) => tx.patch("shot", shot.id, { model: isSuggested ? null : chosen.id }));
    setOpen(false);
  };
  return (
    <>
      <BareButton ref={button} type="button" className="model-button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <strong>{fullName(model)}</strong>
        {why && <span>because {why}</span>}
        <ChevronDown />
      </BareButton>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} label="Choose a model" className="models">
        <Models shot={shot} chosen={model.id} onChoose={choose} />
      </Popover>
    </>
  );
}

function Models({ shot, chosen, onChoose }: { shot: Shot; chosen: string; onChoose: (model: Model) => void }) {
  const [query, setQuery] = useState("");
  const materials = useSelect((store) => JSON.stringify(clipMaterials(store, shot)));
  const isPrivate = useSelect((store) => store.get("project", shot.projectId)?.data.workspace === "private");
  const good = isPrivate ? curated.filter(isHere) : curated;
  const all = isPrivate ? everybody.filter(isHere) : everybody;
  if (isPrivate && all.length === 0) {
    return (
      <div className="models-list">
        <p>Private films stay on this computer, so they can’t use an outside provider. No model on this computer makes clips or pictures yet.</p>
      </div>
    );
  }
  const found = query.trim()
    ? all
        .map((model) => ({ model, rank: score(query, fullName(model)) }))
        .filter(({ rank }) => rank > 0)
        .sort((a, b) => b.rank - a.rank)
        .map(({ model }) => model)
    : good;
  const groups = [
    { label: "Moving", list: found.filter(({ makes }) => makes === "video") },
    { label: "Still", list: found.filter(({ makes }) => makes === "image") },
  ].filter(({ list }) => list.length > 0);
  return (
    <>
      <label className="models-search">
        <Search />
        <input type="search" placeholder={`Search ${all.length - good.length} more`} aria-label="Search every model" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="models-list">
        {groups.map(({ label, list }) => (
          <div key={label} role="radiogroup" aria-label={label}>
            <h3>{label}</h3>
            {list.map((model) => {
              const missing = missingFor(model, JSON.parse(materials));
              return (
                <BareButton key={model.id} type="button" role="radio" aria-checked={model.id === chosen} disabled={missing !== undefined} onClick={() => onChoose(model)}>
                  <strong>{fullName(model)}</strong>
                  <span>{missing ?? model.good}</span>
                </BareButton>
              );
            })}
          </div>
        ))}
        {groups.length === 0 && <p>No model has that name.</p>}
      </div>
    </>
  );
}
