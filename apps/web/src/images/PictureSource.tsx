import { type ReactNode, useCallback, useRef, useState } from "react";
import { Picker } from "../library/Picker";
import { type NewFile, useSelect } from "../store";
import { Button } from "../ui";
import { Film, Image } from "../ui/icons";
import { FilmFrame } from "./FilmFrame";
import { filmsFor } from "./films";
import { NewPictureButton } from "./NewPicture";
import type { Size } from "./sizes";

type PictureSourceProps = {
  projectId: string;
  label: string;
  icon?: ReactNode;
  /** `sources` is what it answers for besides itself, when it comes out of a film. */
  onAsset: (id: string, sources?: string[]) => void;
  /** A frame of a clip becomes a file of its own first. */
  onFrame: (file: File, from: FrameFacts) => void;
  /** The shape a new picture is made for. */
  size: Size;
};
export type FrameFacts = Required<Pick<NewFile, "rights" | "silentOnly" | "madeFrom">>;

/** Three ways to a picture besides dropping one: the library, a frame of a film, or a new one that costs credits. */
export function PictureSource({ projectId, label, icon = <Image />, onAsset, onFrame, size }: PictureSourceProps) {
  const [open, setOpen] = useState<"library" | "film" | null>(null);
  const hasFilms = useSelect((store) => filmsFor(store).length > 0);
  const library = useRef<HTMLButtonElement>(null);
  const film = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(null), []);
  return (
    <>
      <Button ref={library} look="quiet" icon={icon} aria-haspopup="dialog" aria-expanded={open === "library"} onClick={() => setOpen("library")}>
        {label}
      </Button>
      {hasFilms && (
        <Button ref={film} look="quiet" icon={<Film />} aria-haspopup="dialog" aria-expanded={open === "film"} onClick={() => setOpen("film")}>
          Film frame
        </Button>
      )}
      <NewPictureButton projectId={projectId} size={size} />
      <Picker
        anchor={library}
        open={open === "library"}
        onClose={close}
        label="Choose a picture"
        kinds={["asset"]}
        media="image"
        projectId={projectId}
        onPick={({ ids: [id] }) => {
          close();
          if (id) onAsset(id);
        }}
      />
      <FilmFrame
        anchor={film}
        open={open === "film"}
        onClose={close}
        onAsset={(id, sources) => {
          close();
          onAsset(id, sources);
        }}
        onFrame={(file, facts) => {
          close();
          onFrame(file, facts);
        }}
      />
    </>
  );
}
