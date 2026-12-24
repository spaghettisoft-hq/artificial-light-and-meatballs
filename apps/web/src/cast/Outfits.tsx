import { useRef, useState } from "react";
import { type EntityOf, newId } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { useStore } from "../store";
import { MenuButton } from "../ui";
import { Ellipsis } from "../ui/icons";
import { makeUsual, withoutOutfit } from "./wardrobe";
import { BlankPart, Part } from "./Part";
import { Row } from "./Pictures";
import { usePlacing } from "./placing";
import { VIEWS, viewsOf } from "./sheet";
import { useInLook } from "./in-look";

type Character = EntityOf<"character">;
type Outfit = NonNullable<Character["data"]["outfits"]>[number];

/** What else they wear. The usual one is at the top of the page. */
export function Outfits({ character }: { character: Character }) {
  const store = useStore();
  const inLook = useInLook(character.id);
  const { id, data } = character;
  const { outfits = [], usualOutfitId } = data;
  const others = outfits.filter((each) => each.id !== usualOutfitId);
  const [fresh, setFresh] = useState<string | null>(null);
  const add = () => {
    const outfit = { id: newId(), name: "", words: "" };
    store.change("Add an outfit", (tx) => tx.patch("character", id, inLook({ outfits: [...outfits, outfit] })));
    setFresh(outfit.id);
  };
  if (others.length === 0) return <BlankPart title="Also wears" words="Another outfit, with a name a scene can ask for" onAdd={add} />;
  return (
    <Part title="Also wears" add="Add an outfit" onAdd={add}>
      <div className="sheet-outfits">
        {others.map((outfit) => (
          <OtherOutfit key={outfit.id} character={character} outfit={outfit} isFresh={outfit.id === fresh} />
        ))}
      </div>
    </Part>
  );
}

function OtherOutfit({ character, outfit, isFresh }: { character: Character; outfit: Outfit; isFresh: boolean }) {
  const store = useStore();
  const inLook = useInLook(character.id);
  const { find } = usePlacing();
  const { id, data } = character;
  const box = useRef<HTMLElement>(null);
  const views = viewsOf(data, outfit.id);
  const free = VIEWS.filter((place) => !views.some((each) => each.place === place)).map((place) => ({ place, outfitId: outfit.id }));
  const [next] = free;
  const name = outfit.name || "this outfit";
  return (
    <article ref={box}>
      {/* The first picture of an outfit gets an outline. After that they stand alone, as everywhere. */}
      <Row character={character} places={views.length > 0 ? views : free.slice(0, 1)} free={views.length > 0 ? free : free.slice(1)} freeShape={0.42} />
      <header>
        <h3 ref={isFresh ? focusField : undefined}>
          <OutfitWords character={character} outfit={outfit} field="name" />
        </h3>
        <MenuButton
          label={`More for ${name}`}
          icon={<Ellipsis />}
          items={[
            ...(next ? [{ id: "add", label: "Add another side", onSelect: () => box.current && find(next, box.current) }] : []),
            { id: "usual", label: "Make it the usual one", onSelect: () => store.change("Change the usual outfit", (tx) => tx.patch("character", id, inLook(makeUsual(data, outfit.id, newId)))) },
            { id: "out", label: "Take it out", onSelect: () => store.change("Take out an outfit", (tx) => tx.patch("character", id, inLook(withoutOutfit(data, outfit.id)))) },
          ]}
        />
      </header>
      <OutfitWords character={character} outfit={outfit} field="words" />
    </article>
  );
}

const focusField = (element: HTMLElement | null) => element?.querySelector("textarea")?.focus();

const ASKS = { name: "Name it, such as “Bathrobe”", words: "What it is, down to the shoes" };

/** The name or the words of one outfit, edited where they are. */
export function OutfitWords({ character, outfit, field }: { character: Character; outfit: Outfit; field: "name" | "words" }) {
  const { id, data } = character;
  const store = useStore();
  const inLook = useInLook(character.id);
  const save = (text: string) =>
    store.change("Describe an outfit", (tx) => tx.patch("character", id, inLook({ outfits: (data.outfits ?? []).map((each) => (each.id === outfit.id ? { ...each, [field]: text } : each)) })));
  return <DraftText name={`outfit.${outfit.id}.${field}`} label={field === "name" ? "Outfit" : `What ${outfit.name || "it"} is`} placeholder={ASKS[field]} value={outfit[field]} onFinish={save} />;
}
