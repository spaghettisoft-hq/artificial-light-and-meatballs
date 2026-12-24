import { Suspense } from "react";
import { IconButton } from "../ui";
import { X } from "../ui/icons";
import { Boundary } from "./Boundary";
import { crew, lazily } from "./rooms";

type CrewPanelProps = { open: boolean; onClose: () => void; projectId: string | null };

/** The frame for the crew, on the right. It stays mounted once opened, so a draft is never lost. */
export function CrewPanel({ open, onClose, projectId }: CrewPanelProps) {
  if (!crew) return null;
  const Crew = lazily(crew);
  return (
    <aside
      className="crew"
      aria-label="The crew"
      data-open={open ? "" : undefined}
      inert={!open}
      onKeyDown={(event) => event.key === "Escape" && !event.defaultPrevented && onClose()}
    >
      <header>
        <h2>The crew</h2>
        <IconButton label="Close" keys="escape" icon={<X />} onClick={onClose} />
      </header>
      <Boundary what="The crew">
        <Suspense>
          <Crew projectId={projectId} />
        </Suspense>
      </Boundary>
    </aside>
  );
}
