import { type ReactNode, useRef, useState } from "react";
import { Picker } from "../library/Picker";
import type { Drop } from "../media";
import { Button } from "../ui";
import { Library } from "../ui/icons";

type FromLibraryProps = { projectId: string; onAdd: (drop: Drop) => void; /** What the button says. */ children: ReactNode };

/** A file they have, or somebody from the cast, for the meme to be about. */
export function FromLibrary({ projectId, onAdd, children }: FromLibraryProps) {
  const [isChoosing, setChoosing] = useState(false);
  const button = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span ref={button}>
        <Button look="quiet" icon={<Library />} aria-expanded={isChoosing} onClick={() => setChoosing(true)}>
          {children}
        </Button>
      </span>
      <Picker
        anchor={button}
        open={isChoosing}
        onClose={() => setChoosing(false)}
        label="Choose a clip, a picture or somebody from the cast"
        kinds={["asset", "character"]}
        projectId={projectId}
        onPick={(carried) => {
          setChoosing(false);
          onAdd({ files: [], carried });
        }}
      />
    </>
  );
}
