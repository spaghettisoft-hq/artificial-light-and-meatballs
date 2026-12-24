import "../library/library.css";
import "./cast.css";
import { EmptySets } from "../art";
import { LibraryTabs } from "../library/LibraryTabs";
import type { DataOf, EntityOf } from "../protocol";
import { go, pageHref, usePageItem } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { type Store, useEntity, useSelect, useStore } from "../store";
import { Button, EmptyState } from "../ui";
import { Plus } from "../ui/icons";
import { Portrait } from "./Portraits";
import { SetPage } from "./SetPage";

type Category = DataOf<"set">["category"];

const KINDS: Record<Category, string> = { location: "Place", prop: "Prop", screen: "Screen", template: "Template" };
const ORDER = Object.keys(KINDS);

/** Places, props and screens that can be used again. */
export default function Sets() {
  const item = usePageItem();
  return item ? <SetPage key={item} id={item} /> : <Everything />;
}

function Everything() {
  const store = useStore();
  const scroll = useKeptScroll("sets");
  const sets = useSelect((each) => each.list("set").toSorted(byKind));
  const live = useSelect((each) => each.status === "live");
  return (
    <div className="page library-page" ref={scroll}>
      <LibraryTabs>
        {sets.length > 0 && (
          <Button look="quiet" icon={<Plus />} onClick={() => build(store)}>
            New set
          </Button>
        )}
      </LibraryTabs>
      {sets.length === 0 && live ? (
        <EmptyState art={<EmptySets size="100%" />} line="No sets yet. Everyone is standing in a void, being professional about it." action={<Button onClick={() => build(store)}>Add a set</Button>} />
      ) : (
        <ul className="portraits portraits-small">
          {sets.map((set) => (
            <li key={set.id}>
              <Portrait subject={set} detail={<Kind set={set} />} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What it is, and for a place that came with a script, which film it is in. */
function Kind({ set: { projectId, data } }: { set: EntityOf<"set"> }) {
  const film = useEntity("project", projectId ?? undefined)?.data.title;
  return <span className="portrait-detail">{film ? `${KINDS[data.category]}, ${film}` : KINDS[data.category]}</span>;
}

/** The studio's own come first. Every script brings some that are only for its film. */
const byKind = (a: EntityOf<"set">, b: EntityOf<"set">) =>
  Number(a.projectId !== null) - Number(b.projectId !== null) ||
  ORDER.indexOf(a.data.category) - ORDER.indexOf(b.data.category) || a.data.name.localeCompare(b.data.name);

function build(store: Store): void {
  let id = "";
  store.change("Add a set", (tx) => {
    id = tx.create("set", { projectId: null, data: { name: "", category: "location", description: "", notes: "", referenceAssetIds: [] } });
  });
  go(pageHref("sets", id));
}
