import "../library/library.css";
import "./cast.css";
import { EmptyCast } from "../art";
import { type Store, useSelect, useStore } from "../store";
import { Button, EmptyState } from "../ui";
import { Plus } from "../ui/icons";
import { LibraryTabs } from "../library/LibraryTabs";
import { usePageItem } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { addToCast } from "./casting";
import { onTheList } from "./on-the-list";
import { uncastIn } from "./parts";
import { Character } from "./Character";
import { LIKENESS } from "./likeness-words";
import { Portrait } from "./Portraits";

/** Everyone who has ever been in something, or one of them. */
export default function Cast() {
  const item = usePageItem();
  return item ? <Character key={item} id={item} /> : <Everyone />;
}

function Everyone() {
  const store = useStore();
  const scroll = useKeptScroll("cast");
  const people = useSelect((each) => onTheList(each).toSorted((a, b) => a.data.name.localeCompare(b.data.name)));
  const live = useSelect((each) => each.status === "live");
  const uncast = JSON.parse(useSelect((each) => JSON.stringify(uncastIn(each, linesOf(each)).slice(0, MOST)))) as string[];
  const add = (
    <Button look="quiet" icon={<Plus />} onClick={() => addToCast(store)}>
      New character
    </Button>
  );
  return (
    <div className="page library-page" ref={scroll}>
      <LibraryTabs>{people.length > 0 && add}</LibraryTabs>
      {people.length === 0 && live ? (
        <EmptyState
          art={<EmptyCast size="100%" />}
          line="No cast yet. The meatball has offered to play everyone."
          action={uncast.length > 0 ? <Uncast names={uncast} /> : <Button onClick={() => addToCast(store)}>Add a character</Button>}
        />
      ) : (
        <ul className="portraits">
          {people.map((person) => {
            const { label, tone } = LIKENESS[person.data.likeness];
            // Only what needs him earns a word here.
            const urgent = tone === "attention" || tone === "danger";
            return (
              <li key={person.id}>
                <Portrait
                  subject={person}
                  detail={
                    urgent && (
                      <span className="status-word" data-tone={tone}>
                        <span className="status-mark" aria-hidden="true" />
                        {label}
                      </span>
                    )
                  }
                />
              </li>
            );
          })}
        </ul>
      )}
      {people.length > 0 && uncast.length > 0 && (
        <section className="uncast" aria-labelledby="uncast-title">
          <h2 id="uncast-title">Speaking without a part</h2>
          <Uncast names={uncast} />
        </section>
      )}
    </div>
  );
}

/** Whoever speaks in a script and isn't here yet, one press from being cast. */
function Uncast({ names }: { names: readonly string[] }) {
  const store = useStore();
  return (
    <ul className="uncast-names">
      {names.map((name) => (
        <li key={name}>
          <Button icon={<Plus />} onClick={() => addToCast(store, name)}>
            Cast {name}
          </Button>
        </li>
      ))}
    </ul>
  );
}

const MOST = 12;

const linesOf = (store: Store) => store.list("beat").filter(({ projectId }) => store.get("project", projectId)?.data.archived === false);
