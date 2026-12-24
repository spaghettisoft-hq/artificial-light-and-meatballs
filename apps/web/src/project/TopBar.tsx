import { useRef } from "react";
import { ProjectorMark } from "../art";
import { putAway, remove } from "../projects/actions";
import type { EntityOf } from "../protocol";
import { EditableText } from "../shell/EditableText";
import { crew, type Room } from "../shell/rooms";
import { go } from "../shell/router";
import { useStore } from "../store";
import { IconButton, MenuButton, useMarker } from "../ui";
import { Ellipsis, PanelRight } from "../ui/icons";

type TopBarProps = {
  project: EntityOf<"project">;
  rooms: readonly Room[];
  current: string | null;
  href: (room: string) => string;
  onCrew: () => void;
};

/** Title, rooms, crew. Nothing else stays on screen. */
export function TopBar({ project, rooms, current, href, onCrew }: TopBarProps) {
  const store = useStore();
  const tabs = useRef<HTMLElement>(null);
  useMarker(tabs, current ?? "");
  const leave = (act: typeof putAway) => {
    go("/projects");
    act(store, project.id);
  };
  return (
    <header className="topbar">
      <a className="topbar-home" href="/" aria-label="Home">
        <ProjectorMark size={34} />
      </a>
      <h1>
        <EditableText kind="project" id={project.id} field="title" label="Project title" placeholder="Untitled" />
      </h1>
      {rooms.length > 1 && (
        <nav className="room-tabs" aria-label="Rooms" ref={tabs}>
          <span className="segmented-marker" data-marker="" aria-hidden="true" />
          {rooms.map((room) => {
            const here = room.id === current;
            return (
              <a key={room.id} href={href(room.id)} aria-current={here ? "page" : undefined} data-current={here ? "" : undefined}>
                {room.label}
              </a>
            );
          })}
        </nav>
      )}
      <div className="topbar-end">
        <MenuButton
          label="More for this project"
          icon={<Ellipsis />}
          align="end"
          items={[
            { id: "away", label: "Put away", onSelect: () => leave(putAway) },
            { id: "delete", label: "Delete", danger: true, onSelect: () => leave(remove) },
          ]}
        />
        {crew && <IconButton label="The crew" keys="mod+j" icon={<PanelRight />} onClick={onCrew} />}
      </div>
    </header>
  );
}
