import { kept, useKept } from "../shell/kept";
import { InlineText } from "../ui";

const nameOf = (noteId: string) => `reply.${noteId}`;

/** He started to answer this note and has not sent it. */
export const hasReply = (noteId: string): boolean => Boolean(kept(nameOf(noteId))?.trim());

/** A reply to a finished note. Return sends it back to work. Until then the words wait with the note. */
export function Answer({ noteId, onAnswer }: { noteId: string; onAnswer: (text: string) => void }) {
  const [text, setText] = useKept(nameOf(noteId));
  return (
    <div data-own-undo="">
      <InlineText
        className="note-answer"
        label="Say what is still wrong"
        placeholder="Not quite? Say what’s still wrong."
        value={text}
        onChange={setText}
        onSubmit={() => {
          if (!text.trim()) return;
          setText("");
          onAnswer(text);
        }}
      />
    </div>
  );
}
