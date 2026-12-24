import { useLayoutEffect, useRef } from "react";
import { captionFace } from "../../player/CaptionLine";
import { useCardLook } from "../../player/cards/use-look";
import { useEntity, useSelect } from "../../store";
import type { Desk } from "../desk";
import { useEdit } from "../use-desk";
import { useCaptionId } from "./CaptionList";
import type { Caption } from "./captions";

/** The caption on the picture, where it will be read, and where it can be typed. */
export function CaptionOnPicture({ desk }: { desk: Desk }) {
  const id = useCaptionId(desk);
  const caption = useEdit(desk)?.captions?.find((each) => each.id === id);
  // The player's own caption steps aside for this one, also between two of them.
  return caption ? <Words key={caption.id} desk={desk} caption={caption} /> : <span className="caption-on-picture" />;
}

function Words({ desk, caption }: { desk: Desk; caption: Caption }) {
  const words = useRef<HTMLSpanElement>(null);
  const look = useCardLook({ look: useEntity("cut", desk.cut?.id)?.data.look });
  /** What the line says. While he is in it, it can be older than the caption. */
  const shown = useRef(caption.text);
  // Undo may put other words in the line he is in. Nothing else may.
  const asked = useSelect((each) => each.replacements(desk.cut?.id ?? "", "captions"));
  const heard = useRef(asked);
  const show = () => {
    if (words.current && words.current.textContent !== caption.text) words.current.textContent = caption.text;
    shown.current = caption.text;
  };
  useLayoutEffect(() => {
    if (document.activeElement !== words.current || heard.current !== asked) show();
    heard.current = asked;
  }, [caption.text, asked]);
  return (
    <p className="alm-caption caption-on-picture" style={captionFace(look)}>
      <span
        ref={words}
        role="textbox"
        aria-label="Caption"
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        onFocus={() => desk.player.pause()}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onInput={(event) => {
          const typed = event.currentTarget.textContent.replace(/\s*\n\s*/gu, " ");
          desk.rewordCaption({ ...caption, text: shown.current }, typed);
          shown.current = typed;
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
          event.preventDefault();
          event.currentTarget.blur();
        }}
        onBlur={() => {
          desk.flush();
          show();
        }}
      />
    </p>
  );
}
