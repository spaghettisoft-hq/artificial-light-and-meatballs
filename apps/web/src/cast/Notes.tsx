import { type EntityOf, newId } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { useStore } from "../store";
import { IconButton } from "../ui";
import { X } from "../ui/icons";

/** Things that must always be true of someone. Click, type, Return, and the next one is ready to type. */
export function Notes({ character: { id, data } }: { character: EntityOf<"character"> }) {
  const store = useStore();
  const { notes, name } = data;
  const write = (label: string, next: typeof notes) => store.change(label, (tx) => tx.patch("character", id, { notes: next }));
  const without = (gone: string) => notes.filter((each) => each.id !== gone);
  const add = (text: string) =>
    write(`Add a note to ${name}`, [...notes, { id: newId(), text, author: { type: "owner", name: "Director" }, at: new Date().toISOString() }]);
  return (
    <section className="notes" aria-labelledby="notes-title">
      <h2 id="notes-title">Always true</h2>
      <ul>
        {notes.map((note) => (
          <li key={note.id}>
            <DraftText
              name={note.id}
              label="Note"
              value={note.text}
              onFinish={(text) => (text ? write("Edit a note", notes.map((each) => (each.id === note.id ? { ...each, text } : each))) : write("Take out a note", without(note.id)))}
            />
            {note.author.type !== "owner" && <small>{note.author.name}</small>}
            <IconButton label="Take this note out" icon={<X />} onClick={() => write("Take out a note", without(note.id))} />
          </li>
        ))}
        <li className="notes-new">
          <DraftText
            adds
            name={`new-note.${id}`}
            label={`Add a note about ${name || "this character"}`}
            placeholder={notes.length === 0 ? "Say it once, such as “full mustache”" : "Add a note"}
            value=""
            onFinish={add}
          />
        </li>
      </ul>
    </section>
  );
}
