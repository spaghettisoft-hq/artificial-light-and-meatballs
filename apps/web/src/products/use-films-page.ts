import { useCallback, useRef, useState } from "react";
import { useCommands } from "../shell/commands";
import { useKeptScroll, watchTop } from "../shell/scroll";
import { type Selection, useSelection } from "../shell/selection";
import { isTyping } from "../ui";

const filmsIn = (page: HTMLElement | null) => [...(page?.querySelectorAll<HTMLElement>("[data-film]") ?? [])];

/** The film in that direction, by where it is on the page. Shelves can have other widths, so counting isn't enough. */
function nextTo(films: readonly HTMLElement[], from: HTMLElement, key: string): HTMLElement | undefined {
  const at = films.indexOf(from);
  if (key === "ArrowRight") return films[at + 1];
  if (key === "ArrowLeft") return films[at - 1];
  const isDown = key === "ArrowDown";
  const here = from.getBoundingClientRect();
  const beyond = films.map((film) => ({ film, box: film.getBoundingClientRect() })).filter(({ box }) => (isDown ? box.top > here.top + 4 : box.top < here.top - 4));
  const row = isDown ? Math.min(...beyond.map(({ box }) => box.top)) : Math.max(...beyond.map(({ box }) => box.top));
  const inRow = beyond.filter(({ box }) => Math.abs(box.top - row) < 4);
  return inRow.sort((a, b) => Math.abs(a.box.left - here.left) - Math.abs(b.box.left - here.left))[0]?.film;
}

type FilmsPage = {
  ref: (element: HTMLDivElement | null) => (() => void) | undefined;
  /** For the search field, which `/` goes to. */
  field: React.RefObject<HTMLInputElement | null>;
  selection: Selection;
  onKeyDown: (event: React.KeyboardEvent) => void;
  /** Goes from the search to the first film. */
  first: () => void;
};

/** A page of films. Arrow keys walk them, X picks one, Escape lets go and `/` finds. `name` remembers where it was scrolled to. */
export function useFilmsPage(name: string, canFind: boolean): FilmsPage {
  const page = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const keepScroll = useKeptScroll(name);
  // What is on the page, in its order. A film behind "n more" is not picked with the ones around it.
  const [order, setOrder] = useState<readonly string[]>([]);
  const selection = useSelection(order);
  const find = { id: "find-project", title: "Find a project", group: "Projects", keys: "/", words: "filter search", run: () => { field.current?.focus(); field.current?.select(); } };
  useCommands(canFind ? [find] : [], canFind ? "find" : "");
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      page.current = element;
      if (!element) return undefined;
      const look = () => {
        const now = filmsIn(element).map(({ dataset }) => dataset.film ?? "");
        setOrder((before) => (before.join() === now.join() ? before : now));
      };
      look();
      const observer = new MutationObserver(look);
      observer.observe(element, { childList: true, subtree: true });
      const stops = [keepScroll(element), watchTop(element), () => observer.disconnect()];
      return () => stops.forEach((stop) => stop?.());
    },
    [keepScroll],
  );
  const reach = (film: HTMLElement | undefined) => {
    film?.querySelector<HTMLElement>(".cover-link")?.focus();
    film?.scrollIntoView({ block: "nearest" });
  };
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target)) return;
    const film = event.target instanceof Element && !event.target.closest("[popover]") ? event.target.closest<HTMLElement>("[data-film]") : null;
    if (event.key === "Escape" && selection.ids.size > 0) selection.clear();
    else if (film && event.key === "x") selection.toggle(film.dataset.film ?? "", false);
    else if (film && event.key.startsWith("Arrow")) reach(nextTo(filmsIn(page.current), film, event.key));
    else return;
    event.preventDefault();
  };
  return { ref, field, selection, onKeyDown, first: () => reach(filmsIn(page.current)[0]) };
}
