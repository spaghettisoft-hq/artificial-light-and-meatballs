import "../products/products.css";
import { useState } from "react";
import { EmptyProjects } from "../art";
import { AskFilms } from "../products/Ask";
import { FilmsBar } from "../products/FilmsBar";
import { NEW, productsOf } from "../products/products";
import { Shelf } from "../products/Shelf";
import { inOrder, NO_FILTER } from "../products/shelves";
import { useFilmsPage } from "../products/use-films-page";
import { useShelves } from "../products/use-shelves";
import { runCommand } from "../shell/commands";
import { go, pageHref } from "../shell/router";
import { same, useSelect, useStore } from "../store";
import { Button, EmptyState } from "../ui";
import { Plus } from "../ui/icons";

/** Rows on each shelf before the rest waits behind a button. Many shelves are one row each, so he sees them all. */
const rowsFor = (shelves: number): number => (shelves > 3 ? 1 : 2);

/** Drawing every film with a D in it would hold up the next letter. */
const ROWS_FOUND = 5;

/** Every film, on the shelf of what it is for. The ones put away are behind one button at the end. */
export default function Projects() {
  const store = useStore();
  const { shelves, total, filter, change, isMany, counts, isFiltered } = useShelves();
  const products = useSelect(productsOf, same);
  const live = useSelect((each) => each.status === "live");
  const away = useSelect((each) => each.list("project").filter(({ data }) => data.archived));
  const [showAway, setShowAway] = useState(false);
  const { ref, field, selection, onKeyDown, first } = useFilmsPage("projects", isMany);
  // A search is about one film, so what it finds is side by side.
  const films = shelves.flatMap((shelf) => shelf.films);
  const found = filter.query.trim() && films.length > 0 ? { id: "found", product: undefined, films: inOrder(store, films, filter.sort) } : null;

  return (
    <div className="page projects-page" ref={ref} onKeyDown={onKeyDown}>
      <header className="projects-top">
        <h1 className="page-title">Projects</h1>
        <Button look="quiet" icon={<Plus />} onClick={() => go(pageHref("products", NEW))}>
          New workspace
        </Button>
      </header>
      {total === 0 && live ? (
        <EmptyState
          art={<EmptyProjects size="100%" />}
          line="No projects yet. There is a noodle in the gate, so it is not entirely our fault."
          action={<Button onClick={() => runCommand("capture")}>Capture an idea</Button>}
        />
      ) : (
        <>
          {(total > 1 || isFiltered) && (
            <div className="films-ask">
              <AskFilms filter={filter} onChange={change} {...(products.length > 0 && { products })} counts={counts} canFind={isMany} field={field} onEnter={first} />
            </div>
          )}
          {shelves.length === 0 && live && <EmptyState line="No project by that name. Someone looked behind the reels too." action={<Button onClick={() => change(NO_FILTER)}>Show everything</Button>} />}
          <div className="shelves">
            {found && <Shelf shelf={found} selection={selection} rows={ROWS_FOUND} hasName={false} isMixed={products.length > 0 && filter.product === null} />}
            {!found && shelves.map((shelf) => (
              <Shelf key={shelf.id} shelf={shelf} selection={selection} rows={filter.product ? Number.POSITIVE_INFINITY : rowsFor(shelves.length)} hasName={products.length > 0} />
            ))}
          </div>
        </>
      )}
      {away.length > 0 && (
        <div className="put-away">
          <Button look="quiet" aria-expanded={showAway} onClick={() => setShowAway((was) => !was)}>
            {showAway ? "Hide what is put away" : `${away.length} put away`}
          </Button>
          {showAway && <Shelf shelf={{ id: "away", product: undefined, films: away }} selection={selection} rows={Number.POSITIVE_INFINITY} hasName={false} />}
        </div>
      )}
      <FilmsBar selection={selection} />
    </div>
  );
}
