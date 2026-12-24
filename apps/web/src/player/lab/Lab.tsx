import { type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildFilm, type Entity, type Film, filmFromTake, withGap, withLength } from "../../film";
import { SegmentedControl } from "../../ui";
import {
  Compare,
  type FilmPlayer,
  type GapChange,
  type LengthChange,
  Stage,
  Strip,
  type StripMarker,
  SyncGrid,
  useChangedScenes,
  usePlayer,
  usePlayerState,
} from "..";
import { cutFilm, labUrl } from "./bench";
import { CardGallery } from "./CardGallery";
import * as projects from "./project";

const VIEWS = ["demo", "hundred", "cuts", "imported", "slides", "tall", "takes", "compare", "cards"] as const;
type View = (typeof VIEWS)[number];
const OPTIONS = VIEWS.map((value) => ({ value, label: value[0]?.toUpperCase() + value.slice(1) }));

const playerOptions = { resolve: labUrl };

function entitiesFor(view: View, manifest: projects.Manifest): Entity[] {
  if (view === "hundred") return projects.hundredScenes(manifest);
  if (view === "slides") return projects.slidesProject(manifest);
  if (view === "tall") return projects.tallProject(manifest);
  return projects.demoProject(manifest);
}

/** A bench for looking at and playing with the engine. Not part of the app. */
export function Lab({ manifest }: { manifest: projects.Manifest }): ReactElement {
  const first = new URLSearchParams(location.search).get("view");
  const [view, setView] = useState<View>(VIEWS.find((name) => name === first) ?? "demo");
  return (
    <main className="lab">
      <nav>
        <SegmentedControl label="Fixture" value={view} options={OPTIONS} onChange={setView} />
      </nav>
      {view === "cards" ? <CardGallery /> : <Room key={view} view={view} manifest={manifest} />}
    </main>
  );
}

type RoomProps = { view: View; manifest: projects.Manifest };

function Room({ view, manifest }: RoomProps): ReactElement {
  const [entities, setEntities] = useState(() => entitiesFor(view, manifest));
  const [draft, setDraft] = useState<Entity[]>();
  const film = useMemo((): Film => {
    if (view === "cuts") return cutFilm(projects.cutsProject(manifest));
    if (view === "imported") return cutFilm(projects.importedProject(manifest));
    const mix = view === "demo" || view === "hundred" ? { mix: projects.scores() } : {};
    return buildFilm(draft ?? entities, mix);
  }, [view, manifest, entities, draft]);
  const takes = useMemo(() => takeFilms(manifest), [manifest]);
  const revision = useMemo(() => cutFilm(projects.importedRevision(manifest)), [manifest]);
  const original = useMemo(() => cutFilm(projects.importedProject(manifest)), [manifest]);
  const changed = useChangedScenes(original, revision);
  // Takes and cuts being compared bring films of their own.
  const player = usePlayer(view === "takes" || view === "compare" ? undefined : film, playerOptions);
  useEffect(() => {
    window.lab = { film, player };
  }, [film, player]);
  const [markers, setMarkers] = useState<StripMarker[]>([{ id: "one", frame: 200, label: "Hold this longer" }]);
  const [picked, setPicked] = useState<string>();
  const [sound, setSound] = useState("take-0");
  const count = useRef(1);

  const onGap = useCallback(
    ({ beatId, gapFrames, done }: GapChange) => {
      const next = withGap(entities, beatId, gapFrames);
      setDraft(done ? undefined : next);
      if (done) setEntities(next);
    },
    [entities],
  );
  const onLength = useCallback(
    ({ beatId, frames, done }: LengthChange) => {
      const next = withLength(entities, beatId, frames);
      setDraft(done ? undefined : next);
      if (done) setEntities(next);
    },
    [entities],
  );
  const addNote = (frame: number): void => {
    count.current += 1;
    setMarkers((now) => [...now, { id: String(count.current), frame, label: `Note ${count.current}` }]);
  };
  const pick = (number: number): void => setPicked(takes[number - 1]?.id);

  if (view === "compare") {
    return (
      <>
        <Compare player={player} before={original} after={revision} beforeLabel="Cut 1" afterLabel="Cut 2" />
        <Strip player={player} resolve={labUrl} marked={changed} />
      </>
    );
  }
  const grid = (
    <SyncGrid
      player={player}
      items={takes}
      soundId={sound}
      onSound={setSound}
      pickedId={picked}
      onPick={setPicked}
    />
  );
  return (
    <>
      <Stage
        player={player}
        actions={{ onGap, onNote: addNote, onPick: pick }}
        {...(view === "takes" && { picture: grid })}
      >
        <Scores player={player} />
      </Stage>
      <Strip player={player} markers={markers} resolve={labUrl} {...(film.beats.length > 0 && { onGap, onLength })} />
    </>
  );
}

function takeFilms(manifest: projects.Manifest): Array<{ id: string; label: string; film: Film }> {
  const entities = [
    ...projects.demoProject(manifest),
    ...[0, 1, 2, 3].map((n) => projects.takeOf(`take-${n}`, "shot-1-0", n + 1, `take-${n}`)),
  ];
  return [0, 1, 2, 3].flatMap((n) => {
    const film = filmFromTake(`take-${n}`, entities);
    return film ? [{ id: `take-${n}`, label: `Take ${n + 1}`, film }] : [];
  });
}

function Scores({ player }: { player: FilmPlayer }): ReactElement | null {
  const { film, scoreId } = usePlayerState(player);
  if (!film?.scores.length || !scoreId) return null;
  return (
    <SegmentedControl
      label="Score"
      value={scoreId}
      options={film.scores.map(({ id, name }) => ({ value: id, label: name }))}
      onChange={(id) => player.setScore(id)}
    />
  );
}
