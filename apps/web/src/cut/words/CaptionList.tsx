import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ProjectFilm } from "../../player";
import { useSelect, useStore } from "../../store";
import { Button, formatTimecode, InlineText } from "../../ui";
import { BareButton } from "../../ui/Button";
import type { Desk } from "../desk";
import { useEdit } from "../use-desk";
import { captionAt, captionsFromScript, isGuess } from "./captions";

/** Every caption in the order it is read. The words are his to change, and the time to read them follows. */
export function CaptionList({ desk, projectFilm }: { desk: Desk; projectFilm: ProjectFilm }) {
  const store = useStore();
  const cut = useEdit(desk);
  const captions = cut?.captions ?? [];
  const { fps, player } = desk;
  const currentId = useCaptionId(desk);
  const revision = useSelect((each) => each.replacements(desk.cut?.id ?? "", "captions"));
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    // While he types, the list stays where it is.
    if (list.current?.querySelector("textarea:focus")) return;
    list.current?.querySelector("[data-current]")?.scrollIntoView({ block: "nearest" });
  }, [currentId]);
  const isToday = useSelect(() => cut !== undefined && isGuess(cut, projectFilm.entities()));
  const note = isToday && <p className="captions-note">For some of this film ALM only knows today’s script, so check what it writes.</p>;
  const write = () => {
    if (!cut) return;
    const written = captionsFromScript(cut, projectFilm.entities(), fps, (assetId) => player.peaks(assetId));
    // The captions there are stay when there is nothing to put in their place.
    if (written.length === 0) store.say("Nobody says a line of the script in this cut.");
    else desk.change("Write the captions from the script", (edit) => ({ ...edit, captions: written }));
  };
  if (captions.length === 0) {
    return (
      <div className="captions-none">
        <p>This cut has no captions yet.</p>
        <Button onClick={write}>Write them from the script</Button>
        {note}
      </div>
    );
  }
  return (
    <div className="captions">
      <ol ref={list}>
        {captions.map((caption) => (
          <li key={caption.id} data-current={caption.id === currentId ? "" : undefined}>
            <BareButton type="button" className="data" aria-label={`Play from ${formatTimecode(caption.at, fps)}`} onClick={() => player.playFrom(caption.at, 0)}>
              {formatTimecode(caption.at, fps)}
            </BareButton>
            <InlineText
              label={`Caption at ${formatTimecode(caption.at, fps)}`}
              value={caption.text}
              revision={revision}
              onChange={(words, base) => {
                player.pause();
                desk.rewordCaption({ ...caption, text: base }, words);
              }}
              onBlur={() => desk.flush()}
            />
          </li>
        ))}
      </ol>
      <Button look="quiet" onClick={write}>
        Write them again from the script
      </Button>
      {note}
    </div>
  );
}

export function useCaptionId(desk: Desk): string | undefined {
  return useSyncExternalStore(
    (notify) => {
      const stops = [desk.player.onFrame(notify), desk.subscribe(notify)];
      return () => stops.forEach((stop) => stop());
    },
    () => captionAt(desk.edit?.captions ?? [], desk.player.frame)?.id,
  );
}
