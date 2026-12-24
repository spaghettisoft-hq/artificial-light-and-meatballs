import type { ReactNode } from "react";
import { pageHref, usePlace } from "../shell/router";

const TABS = [
  { page: "library", label: "Library" },
  { page: "cast", label: "Cast" },
  { page: "sets", label: "Sets" },
] as const;

/** The page's title is also the way to its neighbors. */
export function LibraryTabs({ children }: { children?: ReactNode }) {
  const place = usePlace();
  const here = place.kind === "page" ? place.page : "";
  return (
    <header className="library-top">
      <nav className="library-tabs" aria-label="Library">
        {TABS.map(({ page, label }) =>
          page === here ? (
            <h1 key={page} aria-current="page">
              {label}
            </h1>
          ) : (
            <a key={page} href={pageHref(page)}>
              {label}
            </a>
          ),
        )}
      </nav>
      {children}
    </header>
  );
}
