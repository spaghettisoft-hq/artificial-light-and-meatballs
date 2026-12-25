import { type PointerEvent as ReactPointerEvent, type RefObject, useRef, useState } from "react";
import { segmentAt, sourcesIn } from "../film";
import { useDeck, useProjectFilm, usePlayerState, useFrame } from "../player";
import { useSelect, useStore } from "../store";
import { Button, Popover, Timecode } from "../ui";
import { BareButton } from "../ui/Button";
import { filmsFor } from "./films";
import { grabFrame } from "./grab-frame";
import type { FrameFacts } from "./PictureSource";

type FilmFrameProps = {
  open: boolean;
  onClose: () => void;
  anchor: RefObject<HTMLElement | null>;
  onAsset: (id: string, sources: string[]) => void;
  onFrame: (file: File, from: FrameFacts) => void;
};

/** Runs along one of his films. A press takes what is on screen. */
export function FilmFrame(props: FilmFrameProps) {
  const { open, onClose, anchor } = props;
  return (
    <Popover open={open} onClose={onClose} anchor={anchor} label="Take a frame from a film" className="film-frame">
      <Films {...props} />
    </Popover>
  );
}

function Films({ onAsset, onFrame }: FilmFrameProps) {
  const films = useSelect((store) => filmsFor(store));
  const [chosen, choose] = useState<string>();
  const film = films.find(({ id }) => id === chosen) ?? films[0];
  if (!film) return null;
  return (
    <>
      {films.length > 1 && (
        <div className="film-frame-films" role="group" aria-label="Films">
          {films.map(({ id, data }) => (
            <BareButton key={id} type="button" aria-pressed={id === film.id} onClick={() => choose(id)}>
              {data.title}
            </BareButton>
          ))}
        </div>
      )}
      <Scrub key={film.id} filmId={film.id} onAsset={onAsset} onFrame={onFrame} />
    </>
  );
}

function Scrub({ filmId, onAsset, onFrame }: { filmId: string } & Pick<FilmFrameProps, "onAsset" | "onFrame">) {
  const store = useStore();
  const projectFilm = useProjectFilm(filmId);
  const { player } = projectFilm;
  const { film } = usePlayerState(player);
  const screen = useRef<HTMLDivElement>(null);
  const [isTaking, setTaking] = useState(false);
  useDeck(player, screen);
  if (!film) return null;

  const run = (event: ReactPointerEvent<HTMLElement>) => {
    const { left, width } = event.currentTarget.getBoundingClientRect();
    player.pause();
    player.seek(Math.round(Math.min(0.999, Math.max(0, (event.clientX - left) / width)) * film.frames));
  };
  const take = async () => {
    const segment = segmentAt(film, player.frame);
    const picture = segment?.picture;
    // It answers for whoever is in the scene, as the film does.
    const sources = segment?.sceneId ? sourcesIn(projectFilm.entities(), new Set([segment.sceneId])) : [];
    const asset = picture && picture.type !== "card" ? store.get("asset", picture.assetId) : undefined;
    if (picture?.type === "still" && asset) {
      onAsset(asset.id, sources);
      return;
    }
    if (!segment || picture?.type !== "video" || !asset) {
      store.say("There is no picture there yet, only words. Try another moment.");
      return;
    }
    setTaking(true);
    try {
      const { rights, silentOnly } = asset.data;
      const inside = picture.hold ? 0 : player.frame - segment.at;
      onFrame(await grabFrame(asset, picture.in + inside, film.fps), { rights, silentOnly, madeFrom: [asset.id, ...sources] });
    } catch (error) {
      store.say(error instanceof Error ? error.message : "That frame didn’t come out. Try the one next to it.");
    } finally {
      setTaking(false);
    }
  };
  return (
    <>
      <div
        className="film-frame-screen"
        style={{ "--ratio": film.width / film.height }}
        onPointerMove={(event) => event.pointerType === "mouse" && run(event)}
        onPointerDown={(event) => {
          if (event.pointerType !== "mouse") event.currentTarget.setPointerCapture(event.pointerId);
          if (event.pointerType !== "mouse") run(event);
        }}
        onPointerMoveCapture={(event) => event.pointerType !== "mouse" && event.buttons > 0 && run(event)}
        onClick={(event) => event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType === "mouse" && void take()}
      >
        <div ref={screen} />
      </div>
      <Spot player={player} frames={film.frames} fps={film.fps} onSeek={(frame) => player.seek(frame)} />
      <Button look="primary" aria-busy={isTaking} onClick={() => void take()}>
        Use this frame
      </Button>
    </>
  );
}

function Spot({ player, frames, fps, onSeek }: { player: ReturnType<typeof useProjectFilm>["player"]; frames: number; fps: number; onSeek: (frame: number) => void }) {
  const frame = useFrame(player);
  return (
    <div className="film-frame-spot">
      <input
        type="range"
        className="slider"
        aria-label="Moment in the film"
        min={0}
        max={Math.max(1, frames - 1)}
        value={frame}
        style={{ "--fill": `${(frame / Math.max(1, frames - 1)) * 100}%` }}
        onChange={(event) => onSeek(event.target.valueAsNumber)}
      />
      <Timecode frame={frame} fps={fps} />
    </div>
  );
}
