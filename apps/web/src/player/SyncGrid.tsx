import "./stage.css";
import "./sync-grid.css";
import { type ReactElement, useEffect, useLayoutEffect, useRef } from "react";
import type { Film } from "../film";
import { IconButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Check, Volume2 } from "../ui/icons";
import type { FilmPlayer } from "./player";

export type SyncItem = { id: string; label: string; film: Film };

export type SyncGridProps = {
  player: FilmPlayer;
  /** Two to four takes or cuts. They play in step, on one clock. */
  items: readonly SyncItem[];
  /** Whose sound plays under all of them. The first, unless you say. */
  soundId?: string;
  onSound?: (id: string) => void;
  pickedId?: string | undefined;
  onPick?: (id: string) => void;
  /** The one a key would act on. It follows the pointer. */
  heldId?: string | undefined;
  onHold?: (id: string) => void;
};

/** Takes side by side on the same sound, so the only thing that differs is the performance. */
export function SyncGrid(props: SyncGridProps): ReactElement {
  const { player, items, soundId = items[0]?.id, onSound, pickedId, onPick, heldId, onHold } = props;
  const sound = items.find((item) => item.id === soundId) ?? items[0];

  useLayoutEffect(() => {
    if (sound) player.setFilm(sound.film, { keepFrame: true });
  }, [player, sound]);

  return (
    <div className="alm-grid" data-count={items.length}>
      {items.map((item, index) => (
        <figure
          key={item.id}
          data-picked={item.id === pickedId || undefined}
          data-held={item.id === heldId || undefined}
          onPointerEnter={() => onHold?.(item.id)}
          onFocus={() => onHold?.(item.id)}
        >
          <GridPicture player={player} film={item.film} />
          <figcaption>
            <BareButton
              type="button"
              className="alm-grid-pick"
              aria-pressed={item.id === pickedId}
              onClick={(event) => {
                event.stopPropagation();
                onPick?.(item.id);
              }}
            >
              <span className="data">{index + 1}</span>
              {item.label}
              {item.id === pickedId && <Check aria-label="Picked" />}
            </BareButton>
            {onSound && (
              <IconButton
                label={`Hear ${item.label}`}
                icon={<Volume2 />}
                pressed={item.id === sound?.id}
                onClick={(event) => {
                  event.stopPropagation();
                  onSound(item.id);
                }}
              />
            )}
          </figcaption>
        </figure>
      ))}
    </div>
  );
}

function GridPicture({ player, film }: { player: FilmPlayer; film: Film }): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  const deck = useRef<ReturnType<FilmPlayer["attach"]>>(undefined);
  const first = useRef(film);
  useLayoutEffect(() => {
    if (!host.current) return undefined;
    const made = player.attach(host.current, first.current, { slots: 2, ahead: 1 });
    deck.current = made;
    return () => {
      deck.current = undefined;
      player.detach(made);
    };
  }, [player]);
  useEffect(() => {
    first.current = film;
    if (deck.current) player.show(deck.current, film);
  }, [player, film]);
  return <div ref={host} className="alm-grid-picture" style={{ aspectRatio: film.width / film.height }} />;
}
