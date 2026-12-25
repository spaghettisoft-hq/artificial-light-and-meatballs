import { useRef } from "react";
import { useArrange, useShared } from "../motion";
import { useCommands } from "../shell/commands";
import { go, hrefTo } from "../shell/router";
import { useEntity, useStore } from "../store";
import { Button, MenuButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Check, Columns2, Copy, Ellipsis, Plus, Trash2 } from "../ui/icons";
import { Artwork } from "./Artwork";
import { addVersion, keepVersion, type Made, removeVersion } from "./versions";
import { is } from "../ui/is";

const open = (id: string) => go(hrefTo({ cut: id, view: undefined }));
const fresh = () => go(hrefTo({ cut: undefined, view: "new" }));

/** Every version so far, side by side. */
export function Wall({ projectId, versions }: { projectId: string; versions: readonly Made[] }) {
  const store = useStore();
  const grid = useRef<HTMLUListElement>(null);
  const keptId = useEntity("project", projectId)?.data.mainCutId;
  useArrange(grid, versions.map(({ cut }) => cut.id).join());
  const compare = () => go(hrefTo({ cut: versions.at(-1)?.cut.id, view: "compare" }));
  useCommands([
    ...versions.slice(0, 9).map(({ cut }, index) => ({ id: `version-${index + 1}`, title: `Open ${cut.data.name}`, group: "Picture", keys: String(index + 1), run: () => open(cut.id) })),
    { id: "version-new", title: "Start another version", group: "Picture", keys: "a", run: fresh },
    ...(versions.length > 1 ? [{ id: "picture-compare", title: "Compare two versions", group: "Picture", keys: "v", run: compare }] : []),
  ]);
  return (
    <div className="versions">
      <header>
        <h2>Versions</h2>
        <span>
          {versions.length > 1 && (
            <Button look="quiet" icon={<Columns2 />} onClick={compare}>
              Compare
            </Button>
          )}
          <Button icon={<Plus />} onClick={fresh}>
            Another version
          </Button>
        </span>
      </header>
      <ul ref={grid}>
        {versions.map((made) => (
          <Tile key={made.cut.id} made={made} isKept={made.cut.id === keptId}>
            <MenuButton
              label={`More for ${made.cut.data.name}`}
              icon={<Ellipsis />}
              align="end"
              items={[
                { id: "keep", label: "Keep this one", icon: <Check />, onSelect: () => keepVersion(store, projectId, made.cut.id) },
                { id: "copy", label: "Make a copy to change", icon: <Copy />, onSelect: () => open(addVersion(store, projectId, made.version)) },
                { id: "delete", label: "Delete", icon: <Trash2 />, danger: true, onSelect: () => removeVersion(store, made.cut) },
              ]}
            />
          </Tile>
        ))}
      </ul>
    </div>
  );
}

function Tile({ made: { cut, version }, isKept, children }: { made: Made; isKept: boolean; children: React.ReactNode }) {
  const ratio = version.width / version.height;
  return (
    <li {...is("cut", cut.id)} data-arrange={cut.id} data-picture={ratio} style={{ "--ratio": ratio }}>
      <BareButton type="button" className="version-art" ref={useShared(`art:${cut.id}`, ratio)} aria-label={`Open ${cut.data.name}`} onClick={() => open(cut.id)}>
        <Artwork version={version} />
      </BareButton>
      <div className="version-name">
        <span>{cut.data.name}</span>
        {isKept && (
          <span className="version-kept">
            <Check /> Kept
          </span>
        )}
        {children}
      </div>
    </li>
  );
}
