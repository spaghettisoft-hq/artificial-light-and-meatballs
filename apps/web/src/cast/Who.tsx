import { useStore } from "../store";
import type { EntityOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { EditableText } from "../shell/EditableText";
import { go, pageHref } from "../shell/router";
import { MenuButton, WholeWords } from "../ui";
import { Ellipsis } from "../ui/icons";
import { readHeight } from "./height";
import { useAnotherLook } from "./LookSwitch";
import { frontOf } from "./making";
import { Likeness } from "./Likeness";
import { More } from "./More";
import { Notes } from "./Notes";
import { OutfitWords } from "./Outfits";
import { usualOutfit } from "./wardrobe";

/** The name, and what has to be true in every shot. */
export function Who({ character, onLook }: { character: EntityOf<"character">; onLook: (lookId: string) => void }) {
  const store = useStore();
  const { id, data } = character;
  const { name, heightCm } = data;
  const outfit = usualOutfit(data);
  const isNew = data.stage === "mockup";
  const another = useAnotherLook(character, onLook);
  const remove = () => {
    go(pageHref("cast"));
    store.change("Delete character", (tx) => tx.delete(id));
    store.say(`${name || "The character"} is deleted.`);
  };
  const measure = (text: string) => {
    const cm = readHeight(text);
    if (text && cm === null) return store.say("Write a height such as 168 cm or 5'6\".");
    store.change("Change the height", (tx) => tx.patch("character", id, { heightCm: cm }));
  };
  return (
    <header className="sheet-who">
      <div className="sheet-name">
        <h1>
          <WholeWords>
            <EditableText kind="character" id={id} field="name" label="Name" placeholder="Name" />
          </WholeWords>
        </h1>
        <MenuButton label={`More for ${name || "this character"}`} icon={<Ellipsis />} align="end" items={[...(!isNew && another.canMake && frontOf(data) ? [{ id: "look", label: "Make another look", onSelect: another.ask }] : []), { id: "delete", label: "Delete", danger: true, onSelect: remove }]} />
        {another.menu}
      </div>
      <div className="sheet-lead" data-long={data.description.length > 120 ? "" : undefined}>
        <More text={isNew ? "" : data.description}>
          <EditableText kind="character" id={id} field="description" label="Who they are" placeholder={isNew ? "What they look like: age, build, face, hair, one odd thing" : "Who they are, in a line"} multiline={isNew} />
        </More>
      </div>
      <Likeness character={character} />
      {!isNew && <Notes character={character} />}
      <section>
        <h2>Wears</h2>
        {outfit ? (
          <>
            <b>
              <OutfitWords character={character} outfit={outfit} field="name" />
            </b>
            <More text={outfit.words}>
              <OutfitWords character={character} outfit={outfit} field="words" />
            </More>
          </>
        ) : (
          <EditableText kind="character" id={id} field="wardrobe" label="Wardrobe" placeholder="Anything they are always in" multiline />
        )}
      </section>
      {!isNew && <section>
        <h2>Height</h2>
        <DraftText name={`height.${id}`} label="Height" placeholder="Such as 168 cm" value={heightCm === undefined ? "" : `${heightCm} cm`} onFinish={measure} />
      </section>}
    </header>
  );
}
