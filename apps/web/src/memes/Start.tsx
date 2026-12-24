import { useRef, useState } from "react";
import type { Drop } from "../media";
import { Picker } from "../library/Picker";
import { useStore } from "../store";
import { Button, InlineText } from "../ui";
import { Library, Upload } from "../ui/icons";
import { useCarriedCaret } from "./carried-caret";
import { giveIdea } from "./rounds";
import { keepWords, useWords } from "./words-draft";

/** Nothing yet. A clip, a picture or a sentence is enough. */
export function Start({ projectId, onAdd }: { projectId: string; onAdd: (drop: Drop) => void }) {
  const store = useStore();
  const text = useWords(projectId);
  const [isChoosing, setChoosing] = useState(false);
  const choose = useRef<HTMLSpanElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const caret = useCarriedCaret(field);
  const say = () => {
    if (!text.trim()) return;
    field.current?.blur();
    giveIdea(store, projectId);
  };
  return (
    <div className="meme-start">
      {/* These words are not in the studio yet, so undo is about them. */}
      <span className="meme-unsent" data-own-undo="">
        <InlineText ref={field} onFocus={caret.enter} onBlur={caret.leave} className="meme-start-text" label="What is funny" placeholder="Drop a clip. Or say what’s funny." autoFocus value={text} onChange={(words) => keepWords(projectId, words)} onSubmit={say} />
      </span>
      <div className="meme-start-ways">
        <Button icon={<Upload />} onClick={() => files.current?.click()}>
          Choose a file
        </Button>
        <span ref={choose}>
          <Button look="quiet" icon={<Library />} aria-expanded={isChoosing} onClick={() => setChoosing(true)}>
            From the library
          </Button>
        </span>
        <input ref={files} type="file" accept="video/*,image/*" hidden aria-label="Choose a clip or a picture" onChange={(event) => onAdd({ files: [...(event.target.files ?? [])], carried: null })} />
      </div>
      <Picker
        anchor={choose}
        open={isChoosing}
        onClose={() => setChoosing(false)}
        label="Choose a clip or a picture"
        kinds={["asset"]}
        projectId={projectId}
        onPick={(carried) => {
          setChoosing(false);
          onAdd({ files: [], carried });
        }}
      />
    </div>
  );
}
