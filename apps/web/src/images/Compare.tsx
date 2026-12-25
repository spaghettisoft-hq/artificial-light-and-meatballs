import { useState } from "react";
import { go, hrefTo } from "../shell/router";
import { useCommands } from "../shell/commands";
import { useEntity, useStore } from "../store";
import { Button, IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { ArrowLeft, Check } from "../ui/icons";
import { Artwork } from "./Artwork";
import { keepVersion, type Made } from "./versions";

/** Two versions next to each other, as large as they go. Keeping one leaves the rest where they are. */
export function Compare({ projectId, versions, firstId }: { projectId: string; versions: readonly Made[]; firstId: string | undefined }) {
  const store = useStore();
  const keptId = useEntity("project", projectId)?.data.mainCutId;
  const first = Math.max(0, versions.findIndex(({ cut }) => cut.id === firstId));
  const [sides, setSides] = useState<[string | undefined, string | undefined]>(() => [versions[first]?.cut.id, versions[first > 0 ? first - 1 : 1]?.cut.id]);
  const [side, setSide] = useState<0 | 1>(1);
  const shown = sides.map((id) => versions.find(({ cut }) => cut.id === id));
  const leave = () => go(hrefTo({ view: undefined, cut: undefined }));
  const keep = (made: Made) => {
    keepVersion(store, projectId, made.cut.id);
    leave();
  };
  /** Puts a version on the side he pressed last. One that is already up changes places. */
  const put = (id: string) =>
    setSides(([left, right]) => {
      if (id === left || id === right) return [right, left];
      return side === 0 ? [id, right] : [left, id];
    });
  useCommands([
    { id: "compare-back", title: "Back to every version", group: "Picture", keys: ["escape", "v"], run: leave },
    ...versions.slice(0, 9).map(({ cut }, index) => ({ id: `compare-${index + 1}`, title: `Compare with ${cut.data.name}`, group: "Picture", keys: String(index + 1), run: () => put(cut.id) })),
  ]);
  return (
    <div className="compare-room">
      <IconButton className="start-back" label="Back to every version" keys="escape" icon={<ArrowLeft />} onClick={leave} />
      <div className="compare-pair">
        {shown.map(
          (made, index) =>
            made && (
              <figure key={made.cut.id} style={{ "--ratio": made.version.width / made.version.height }} data-side={index === side && versions.length > 2 ? "" : undefined}>
                <BareButton type="button" aria-label={`${made.cut.data.name}. Change this side`} onClick={() => setSide(index === 0 ? 0 : 1)}>
                  <Artwork version={made.version} />
                </BareButton>
                <figcaption>
                  <b>{made.cut.data.name}</b>
                  {made.cut.id === keptId ? (
                    <span className="version-kept">
                      <Check /> Kept
                    </span>
                  ) : (
                    <Button onClick={() => keep(made)}>Keep this one</Button>
                  )}
                </figcaption>
              </figure>
            ),
        )}
      </div>
      {versions.length > 2 && (
        <div className="compare-row" role="group" aria-label="Every version">
          {versions.map(({ cut, version }) => (
            <BareButton key={cut.id} type="button" aria-label={cut.data.name} aria-pressed={sides.includes(cut.id)} style={{ "--ratio": version.width / version.height }} onClick={() => put(cut.id)}>
              <Artwork version={version} />
            </BareButton>
          ))}
        </div>
      )}
    </div>
  );
}
