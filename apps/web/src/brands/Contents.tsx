import { type RefObject, useEffect, useState } from "react";
import { prefersReducedMotion } from "../motion";
import { BareButton } from "../ui/Button";

export type Chapter = { id: string; name: string };

/** The book's contents, always in reach. It says where he is, and a press goes there. */
export function Contents({ chapters, page }: { chapters: readonly Chapter[]; page: RefObject<HTMLElement | null> }) {
  const [at, setAt] = useState(chapters[0]?.id);
  const key = chapters.map(({ id }) => id).join();
  useEffect(() => {
    const element = page.current;
    if (!element || typeof IntersectionObserver === "undefined") return undefined;
    const isIn = new Set<string>();
    const watch = new IntersectionObserver(
      (seen) => {
        for (const { target, isIntersecting } of seen) isIn[isIntersecting ? "add" : "delete"]((target as HTMLElement).dataset.chapter ?? "");
        const first = key.split(",").find((id) => isIn.has(id));
        if (first) setAt(first);
      },
      // A line across the upper third. The chapter on it is the one he reads.
      { root: element.closest(".page"), rootMargin: "-30% 0px -69% 0px" },
    );
    for (const chapter of element.querySelectorAll("[data-chapter]")) watch.observe(chapter);
    return () => watch.disconnect();
  }, [page, key]);
  if (chapters.length < 3) return null;
  return (
    <nav className="kit-contents" aria-label="In this workspace">
      {chapters.map(({ id, name }) => (
        <BareButton
          key={id}
          type="button"
          aria-current={at === id ? "true" : undefined}
          onClick={() => page.current?.querySelector(`[data-chapter="${id}"]`)?.scrollIntoView({ block: "start", behavior: prefersReducedMotion() ? "auto" : "smooth" })}
        >
          {name}
        </BareButton>
      ))}
    </nav>
  );
}
