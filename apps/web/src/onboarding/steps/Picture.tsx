import { useRef, useState } from "react";
import { useStore } from "../../store";
import { Button } from "../../ui";
import { Next } from "../Next";
import { bringPicture, PICTURE_TYPES, startFilm } from "../starter";

/** The first scene is a picture: the one on the canvas, or one of theirs. */
export function Picture({ onNext }: { onNext: () => void }) {
  const store = useStore();
  const [isBusy, setBusy] = useState(false);
  const files = useRef<HTMLInputElement>(null);
  const go = async (isReady: Promise<unknown>): Promise<void> => {
    setBusy(true);
    const isDone = await isReady;
    setBusy(false);
    if (isDone) onNext();
  };
  return (
    <>
      <h1>Start with a picture.</h1>
      <p>It’s the first scene of your film. There is always a film, from here on.</p>
      <div className="welcome-ways">
        <Next onPress={() => void go(startFilm(store))} isOff={isBusy}>
          Use this one
        </Next>
        <Button disabled={isBusy} onClick={() => files.current?.click()}>
          Use mine
        </Button>
        <input
          ref={files}
          type="file"
          hidden
          aria-label="A picture of yours"
          accept={PICTURE_TYPES.join()}
          onChange={({ target }) => {
            const [file] = target.files ?? [];
            // Or the same one again would be no change.
            target.value = "";
            if (file) void go(bringPicture(store, file));
          }}
        />
      </div>
      <p className="welcome-small">A PNG, a JPEG or a WebP. It stays on this computer.</p>
    </>
  );
}
