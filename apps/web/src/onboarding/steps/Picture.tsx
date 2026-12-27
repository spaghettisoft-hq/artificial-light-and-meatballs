import { useRef, useState } from "react";
import { useStore } from "../../store";
import { Button } from "../../ui";
import { Next } from "../Next";
import { bringPicture, PICTURE_TYPES, startFilm } from "../starter";

const STUDIO_ROOMS = ["Script", "Rough Cut", "Produce", "Edit", "Publish"] as const;

/** Welcome screen and first scene: "Are You Eating?" on the canvas, or a picture of theirs. */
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
      <p className="welcome-kicker">Artificial Light and Meatballs</p>
      <h1>Make the film before you pay for a clip.</h1>
      <p>Start with “Are You Eating?” — or drop in a picture of your own. There is always a film, from here on.</p>
      <ol className="welcome-rooms" aria-label="The five rooms of a film">
        {STUDIO_ROOMS.map((room) => (
          <li key={room}>{room}</li>
        ))}
      </ol>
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
      <p className="welcome-small">No account, no download and no model yet. A PNG, JPEG or WebP of yours stays on this computer.</p>
    </>
  );
}
