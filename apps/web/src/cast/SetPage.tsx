import { useMemo } from "react";
import { EditableText } from "../shell/EditableText";
import { go, pageHref } from "../shell/router";
import { ownPicture } from "../production/place-picture";
import { useEntity, useSelect, useStore } from "../store";
import { MenuButton, SegmentedControl, WholeWords } from "../ui";
import { Ellipsis } from "../ui/icons";
import { Back } from "./Back";
import { EmptySet } from "./EmptySet";
import { Gone } from "./Character";
import { Films } from "./Films";
import { filmsWithSet } from "./appearances";
import { setWords } from "./prompt";
import { PromptWords } from "./PromptWords";
import { References } from "./References";

const CATEGORIES = [
  { value: "location", label: "Place" },
  { value: "prop", label: "Prop" },
  { value: "screen", label: "Screen" },
  { value: "template", label: "Template" },
] as const;

/** One set, prop or screen. The same page as a character, with less to say. */
export function SetPage({ id }: { id: string }) {
  const store = useStore();
  const set = useEntity("set", id);
  const films = useSelect((each) => filmsWithSet(each, id));
  const words = useMemo(() => (set ? setWords(set.data) : []), [set]);
  // Until he puts in a picture of his own, the drawn one is what the place looks like.
  const isDrawn = useSelect((each) => set?.data.category === "location" && each.get("asset", set.data.emptyAssetId) !== undefined && !ownPicture(each, set));
  if (!set) return <Gone page="sets" />;
  const { name, category } = set.data;
  return (
    <article className="page dossier">
      <Back page="sets" />
      <div className="dossier-look">
        {isDrawn && <EmptySet set={set} />}
        <References owner={set} isBare={isDrawn} />
        {category === "location" && !isDrawn && <EmptySet set={set} />}
        <PromptWords words={words} who={name || "it"} />
      </div>
      <div className="dossier-facts">
        <header>
          <h1>
            <WholeWords>
              <EditableText kind="set" id={id} field="name" label="Name" placeholder="Name" />
            </WholeWords>
          </h1>
          <MenuButton
            label={`More for ${name || "this set"}`}
            icon={<Ellipsis />}
            align="end"
            items={[
              {
                id: "delete",
                label: "Delete",
                danger: true,
                onSelect: () => {
                  go(pageHref("sets"));
                  store.change("Delete set", (tx) => tx.delete(id));
                  store.say(`${name || "The set"} is deleted.`);
                },
              },
            ]}
          />
        </header>
        <div className="dossier-lead">
          <EditableText kind="set" id={id} field="description" label="What it is" placeholder="What it is, in a line" />
        </div>
        <SegmentedControl
          label="Kind of set"
          value={category}
          options={CATEGORIES}
          onChange={(next) => store.change("Change the kind of set", (tx) => tx.patch("set", id, { category: next }))}
        />
        <section className="notes">
          <h2>Always true</h2>
          <EditableText kind="set" id={id} field="notes" label="Notes" placeholder="Say it once, such as “the clock never works”" multiline />
        </section>
        {category === "location" && (
          <section className="notes">
            <h2>Who is where</h2>
            <EditableText kind="set" id={id} field="seating" label="Who is where" placeholder="Such as “Percy in the left armchair, Bruno in the right one”, seen from the front" multiline />
          </section>
        )}
      </div>
      <Films ids={films} />
    </article>
  );
}
