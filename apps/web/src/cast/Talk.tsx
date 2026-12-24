import type { DataOf, EntityOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { EditableText } from "../shell/EditableText";
import { useStore } from "../store";
import { IconButton } from "../ui";
import { X } from "../ui/icons";
import { Part } from "./Part";
import { Field, hasProposal, Proposals } from "./Words";

type Character = EntityOf<"character">;
type SayAs = NonNullable<DataOf<"character">["sayAs"]>[number];

/** How they talk: the lines they are known for, the way they say things, and the words they never use. */
export function Talk({ character }: { character: Character }) {
  const { id, data } = character;
  const { catchphrases = [], neverSays = [], sayAs = [], speechStyle } = data;
  const isEmpty = !speechStyle && catchphrases.length + neverSays.length + sayAs.length === 0 && !["speechStyle", "catchphrases", "neverSays"].some((field) => hasProposal(data, field as "speechStyle"));
  return (
    <Part title="How they talk" isEmpty={isEmpty}>
      <div className="sheet-stack">
        <div className="sheet-phrases" data-any={catchphrases.length > 0 ? "" : undefined}>
          <TextList character={character} field="catchphrases" one="Catchphrase" asks="Something they always say" />
          <Proposals character={character} field="catchphrases" />
        </div>
        <div className="sheet-words">
          <Field title="Style" wide>
            <EditableText kind="character" id={id} field="speechStyle" label="How they talk" placeholder="Short or long, dry or loud" multiline />
            <Proposals character={character} field="speechStyle" />
          </Field>
          <Field title="Never says">
            <TextList character={character} field="neverSays" one="Word they never say" asks="A word they never use" />
            <Proposals character={character} field="neverSays" />
          </Field>
          <Field title="Say it as">
            <Pronunciations character={character} />
          </Field>
        </div>
      </div>
    </Part>
  );
}

/** Short lines, each edited in place. Return adds one and is ready for the next. */
function TextList({ character: { id, data }, field, one, asks }: { character: Character; field: "catchphrases" | "neverSays"; one: string; asks: string }) {
  const store = useStore();
  const list = data[field] ?? [];
  const write = (label: string, next: readonly string[]) => store.change(label, (tx) => tx.patch("character", id, { [field]: [...new Set(next)] }));
  const name = one.toLowerCase();
  return (
    <ul className="sheet-list">
      {list.map((text) => (
        <li key={text}>
          <DraftText
            name={`${field}.${id}.${text}`}
            label={one}
            value={text}
            onFinish={(next) => (next ? write(`Edit a ${name}`, list.map((each) => (each === text ? next : each))) : write(`Take out a ${name}`, list.filter((each) => each !== text)))}
          />
          <IconButton label={`Take out “${text}”`} icon={<X />} onClick={() => write(`Take out a ${name}`, list.filter((each) => each !== text))} />
        </li>
      ))}
      <li>
        <DraftText adds name={`${field}.${id}`} label={`Add a ${name}`} placeholder={list.length > 0 ? "And another" : asks} value="" onFinish={(text) => write(`Add a ${name}`, [...list, text])} />
      </li>
    </ul>
  );
}

/** Names and words that a voice gets wrong, and how they sound. */
function Pronunciations({ character: { id, data } }: { character: Character }) {
  const store = useStore();
  const { sayAs = [] } = data;
  const write = (label: string, next: readonly SayAs[]) => store.change(label, (tx) => tx.patch("character", id, { sayAs: [...next] }));
  const add = (word: string) => !sayAs.some((each) => each.word === word) && write("Add a pronunciation", [...sayAs, { word, as: "" }]);
  return (
    <ul className="sheet-list">
      {sayAs.map((each) => (
        <li key={each.word}>
          <span>{each.word}</span>
          <DraftText
            name={`say.${id}.${each.word}`}
            label={`How ${each.word} sounds`}
            placeholder="how it sounds"
            value={each.as}
            onFinish={(as) => write("Change a pronunciation", sayAs.map((other) => (other === each ? { ...each, as } : other)))}
          />
          <IconButton label={`Take out ${each.word}`} icon={<X />} onClick={() => write("Take out a pronunciation", sayAs.filter((other) => other !== each))} />
        </li>
      ))}
      <li>
        <DraftText adds name={`say.${id}`} label="Add a word a voice gets wrong" placeholder={sayAs.length > 0 ? "And another" : "A word a voice gets wrong"} value="" onFinish={add} />
      </li>
    </ul>
  );
}
