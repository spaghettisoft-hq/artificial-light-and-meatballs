import "./project.css";
import { Suspense, useEffect, useRef } from "react";
import { EmptyReview, TitleCard } from "../art";
import { useArrange, useShared } from "../motion";
import { ratioOf } from "../projects/film-facts";
import { useSeesRun } from "../production/watch";
import { Boundary } from "../shell/Boundary";
import { film, lazily, preload, type Room, roomIn, roomsFor } from "../shell/rooms";
import { useCommands } from "../shell/commands";
import { go, here, hrefOf, type Place } from "../shell/router";
import { useKeptScroll } from "../shell/scroll";
import { useGround } from "../splicey/ground";
import { useEntity, useSelect, useStore } from "../store";
import { EmptyState } from "../ui";
import { useVoices } from "../voices/use-voices";
import { Idea } from "./Idea";
import { LateWords } from "../idea/LateWords";
import { useStageFlight } from "./stage-flight";
import { TopBar } from "./TopBar";
import { is } from "../ui/is";

type ProjectScreenProps = { place: Extract<Place, { kind: "project" }>; onCrew: () => void };

/**
 * The frame every room lives in. The stage and the strip belong to this component and stay mounted
 * while the room beside them changes, so the film never loses its place.
 */
export function ProjectScreen({ place, onCrew }: ProjectScreenProps) {
  const { id } = place;
  const store = useStore();
  const project = useEntity("project", id);
  const ratio = project ? ratioOf(project.data) : 16 / 9;
  const share = useShared(`stage:${id}`, ratio);
  const room = project ? roomIn(project.data.type, place.room) : null;
  const scroll = useKeptScroll(`${id}/${room?.id ?? "idea"}`);
  const rooms = project ? roomsFor(project.data.type) : [];
  usePreload(rooms);
  // With no scenes and no cut there is nothing to play or to scrub, only a name in the light.
  const unwritten = useSelect((each) => each.hasProject(id) && each.list("scene", id).length + each.list("cut", id).length === 0);
  const asked = room?.layout ?? "beside";
  const layout = typeof asked === "function" ? asked(place.at) : asked;
  const body = useRef<HTMLDivElement>(null);
  // The picture and the strip move to their new places when a room is laid out differently.
  useArrange(body, project ? layout : "");
  useStageFlight(body, layout);
  useGround(body, project && !unwritten ? layout : "");
  useVoices(id, !room?.spoken);
  useRoomCommands(rooms, room);
  useSeesRun(id);

  useEffect(() => {
    store.projectOnScreen = id;
    return () => {
      store.projectOnScreen = null;
    };
  }, [store, id]);

  /** It went with his last Cmd+Z. */
  const isTakenBack = useSelect((each) => each.nextRedo?.ops.some((op) => op.id === id) ?? false);

  if (!project) {
    if (store.status === "starting") return null;
    return (
      <EmptyState
        art={<EmptyReview size="100%" />}
        line={isTakenBack ? "You took this project back. Cmd+Shift+Z brings it again." : "This project is not on the shelf. It may have been deleted, and Cmd+Z brings it back."}
        action={
          <a className="button button-plain" href="/projects">
            See every project
          </a>
        }
      />
    );
  }

  const Stage = lazily(film.Stage);
  const Strip = lazily(film.Strip);
  const Room = room && lazily(room.load);
  return (
    <div className="project" data-layout={layout}>
      <TopBar project={project} rooms={rooms} current={room?.id ?? null} href={(to) => hrefOf({ ...place, room: to })} onCrew={onCrew} />
      <LateWords projectId={id} />
      <div className="project-body" ref={body}>
        {layout !== "solo" && (
          <section className="stage" {...(place.at.scene && is("drawing", place.at.scene, "", "on the stage"))} aria-label="Stage" ref={share} data-arrange="stage" data-picture={ratio}>
            {unwritten ? (
              <div className="stage-card" style={{ aspectRatio: ratio }}>
                <TitleCard title={project.data.title} />
              </div>
            ) : (
              <Boundary what="The picture">
                <Suspense>
                  <Stage projectId={id} />
                </Suspense>
              </Boundary>
            )}
          </section>
        )}
        {!unwritten && layout !== "solo" && (
          <section className="strip" aria-label="The whole film" data-arrange="strip">
            <Boundary what="The filmstrip">
              <Suspense>
                <Strip projectId={id} />
              </Suspense>
            </Boundary>
          </section>
        )}
        <section className="room" aria-label={room?.label ?? "The idea"} ref={scroll} key={room?.id ?? "idea"}>
          <Boundary what="This room">
            <Suspense>{Room ? <Room projectId={id} /> : <Idea projectId={id} />}</Suspense>
          </Boundary>
        </section>
      </div>
    </div>
  );
}

/** Every room by name in Cmd+K, and the next one along by key, at the frame he is on. */
function useRoomCommands(all: readonly Room[], current: Room | null): void {
  const at = all.findIndex(({ id }) => id === current?.id);
  const enter = (room: Room | undefined) => {
    const place = here();
    if (room && place.kind === "project") go(hrefOf({ ...place, room: room.id }));
  };
  useCommands([
    ...all.map((room) => ({ id: `room-${room.id}`, title: `Go to ${room.label}`, group: "Rooms", words: "room open", run: () => enter(room) })),
    ...(all.length > 1
      ? [
          { id: "room-back", title: "Previous room", group: "Rooms", keys: "alt+arrowleft", keyOnly: true, run: () => enter(all[at - 1]) },
          { id: "room-on", title: "Next room", group: "Rooms", keys: "alt+arrowright", keyOnly: true, run: () => enter(all[at + 1]) },
        ]
      : []),
  ]);
}

/** Fetches the other rooms while nothing is happening, so the next tab opens in one frame. */
function usePreload(rooms: readonly Room[]): void {
  const ids = rooms.map(({ id }) => id).join();
  const latest = useRef(rooms);
  useEffect(() => {
    latest.current = rooms;
  });
  useEffect(() => {
    if (ids === "") return undefined;
    const timer = window.setTimeout(() => void Promise.allSettled(latest.current.map((room) => preload(room.load))), 600);
    return () => window.clearTimeout(timer);
  }, [ids]);
}
