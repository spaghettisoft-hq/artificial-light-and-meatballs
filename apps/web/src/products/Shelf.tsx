import { useLayoutEffect, useRef, useState } from "react";
import { useArrange } from "../motion";
import { Cover } from "../projects/Cover";
import { pageHref } from "../shell/router";
import type { Selection } from "../shell/selection";
import { Button } from "../ui";
import { ChevronRight } from "../ui/icons";
import { FilmMenu } from "./FilmMenu";
import { ProductMark } from "./Mark";
import type { Shelf as ShelfOf } from "./shelves";
import { is } from "../ui/is";

type ShelfProps = {
  shelf: ShelfOf;
  selection: Selection;
  /** How many rows before the rest waits behind a button. */
  rows: number;
  /** Off when the page is about this one product, or when there are no products at all. */
  hasName?: boolean;
  /** What the button for the rest says. Without it, how many more there are. */
  more?: string;
  /** Films of several products are on it, so each says which it is for. */
  isMixed?: boolean;
};

/** One product's films, the newest work first. Its name leads to its page. */
export function Shelf({ shelf, selection, rows, hasName = true, more, isMixed = false }: ShelfProps) {
  const { id, product, films } = shelf;
  const grid = useRef<HTMLUListElement>(null);
  const [isOpen, setOpen] = useState(false);
  const columns = useColumns(grid);
  const fits = columns * rows;
  const isLong = films.length > fits;
  const shown = isOpen || !isLong ? films : films.slice(0, fits);
  useArrange(grid, shown.map((film) => film.id).join());
  const label = `shelf-${id}`;
  return (
    <section className="shelf" aria-labelledby={hasName ? label : undefined} data-selecting={selection.ids.size > 0 ? "" : undefined}>
      {hasName && (
        <header>
          <h2 id={label}>
            {product ? (
              <a href={pageHref("products", product.id)} {...is("workspace", product.id)}>
                <ProductMark product={product} />
                {product.name}
                <ChevronRight />
              </a>
            ) : (
              "No workspace"
            )}
          </h2>
          <span className="shelf-count">{films.length}</span>
          {isLong && (
            <Button look="quiet" aria-expanded={isOpen} onClick={() => setOpen((was) => !was)}>
              {isOpen ? "Show fewer" : `${films.length - fits} more`}
            </Button>
          )}
        </header>
      )}
      <ul className="shelf-films" ref={grid}>
        {shown.map(({ id: film, data }) => (
          <li key={film} data-arrange={film} data-film={film} data-selected={selection.ids.has(film) ? "" : undefined}>
            <Cover
              projectId={film}
              hasProduct={isMixed}
              onPick={selection.ids.size > 0 ? (event) => selection.toggle(film, event.shiftKey) : undefined}
              before={
                <input
                  type="checkbox"
                  className="pick"
                  aria-label={`Select ${data.title}`}
                  checked={selection.ids.has(film)}
                  onChange={() => undefined}
                  onClick={(event) => selection.toggle(film, event.shiftKey)}
                />
              }
              action={<FilmMenu projectId={film} onSelect={() => selection.toggle(film)} />}
            />
          </li>
        ))}
      </ul>
      {!hasName && isLong && (
        <Button look="quiet" className="shelf-more" onClick={() => setOpen((was) => !was)}>
          {isOpen ? "Show fewer" : (more ?? `${films.length - fits} more`)}
        </Button>
      )}
    </section>
  );
}

/** How many covers fit side by side, which the grid itself decides. */
function useColumns(grid: React.RefObject<HTMLUListElement | null>): number {
  const [columns, setColumns] = useState(4);
  useLayoutEffect(() => {
    const element = grid.current;
    if (!element) return undefined;
    const count = () => {
      const { gridTemplateColumns } = getComputedStyle(element);
      // Hidden, it has no columns.
      if (gridTemplateColumns.endsWith("px")) setColumns(gridTemplateColumns.split(" ").length);
    };
    count();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(count);
    observer.observe(element);
    return () => observer.disconnect();
  }, [grid]);
  return columns;
}
