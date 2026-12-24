import { type ReactNode, useState } from "react";
import type { DataOf, PatchOf } from "../protocol";
import { useSelect } from "../store";
import { Button } from "../ui";
import { useKept } from "../shell/kept";
import { SWEARING, type ToneOf } from "./Tone";

type Draft = Partial<DataOf<"brand">>;
type Field = keyof typeof TITLES;
const TITLES = { look: "Look", voice: "Voice", humor: "What’s funny here", serious: "When it’s serious", tone: "How far it goes", taglines: "Taglines", bannedWords: "Never says", colors: "Colors", castIds: "Its cast" };

const isSaid = (value: unknown): boolean => (typeof value === "string" ? value.trim() !== "" : Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null);

/** What is still on offer: what ALM wrote for a page that is empty now, and that he hasn't turned down. */
export function openOffers(data: DataOf<"brand">, draft: Draft, turnedDown: readonly string[]): Field[] {
  const isOpen = (field: Field) => isSaid(draft[field]) && !turnedDown.includes(field) && (field === "tone" ? Object.keys(draft.tone ?? {}).some((part) => data.tone?.[part as keyof ToneOf] === undefined) : !isSaid(data[field]));
  return (Object.keys(TITLES) as Field[]).filter(isOpen);
}

type OffersProps = {
  jobId: string;
  data: DataOf<"brand">;
  draft: Draft;
  write: (label: string, patch: PatchOf<"brand">) => void;
};

/** ALM's first draft of what is empty. Nothing counts until he takes it, and then it is his to change. */
export function Offers({ jobId, data, draft, write }: OffersProps) {
  const [down, setDown] = useKept(`kit.offers.${jobId}`);
  const turnedDown = down.split(",");
  const open = openOffers(data, draft, turnedDown);
  // What he takes leaves the list, and the button under his pointer must not become the next one's.
  const [isTaking, setTaking] = useState(false);
  if (open.length === 0) return null;
  const partOf = (field: Field): PatchOf<"brand"> => (field === "tone" ? { tone: { ...draft.tone, ...data.tone } } : { [field]: draft[field] });
  const take = (label: string, fields: readonly Field[]) => {
    if (isTaking) return;
    setTaking(true);
    window.setTimeout(() => setTaking(false), 250);
    write(label, Object.assign({}, ...fields.map(partOf)) as PatchOf<"brand">);
  };
  return (
    <section className="kit-offers" aria-labelledby="kit-offers">
      <header>
        <h2 id="kit-offers">ALM’s first draft</h2>
        <p>None of it counts until you take it.</p>
        {open.length > 1 && (
          <Button look="primary" onClick={() => take("Take ALM’s draft", open)}>
            Take all of it
          </Button>
        )}
      </header>
      <dl>
        {open.map((field) => (
          <div key={field}>
            <dt>{TITLES[field]}</dt>
            <dd>
              <Offer field={field} draft={draft} />
            </dd>
            <span>
              <Button aria-label={`Take ${TITLES[field].toLowerCase()}`} onClick={() => take(`Take ALM’s ${TITLES[field].toLowerCase()}`, [field])}>
                Take it
              </Button>
              <Button look="quiet" aria-label={`Leave ${TITLES[field].toLowerCase()} out`} onClick={() => setDown([...turnedDown.filter(Boolean), field].join())}>
                Leave it out
              </Button>
            </span>
          </div>
        ))}
      </dl>
    </section>
  );
}

function Offer({ field, draft }: { field: Field; draft: Draft }): ReactNode {
  const names = useSelect((store) => (draft.castIds ?? []).flatMap((id) => store.get("character", id)?.data.name ?? []).join(", "));
  if (field === "castIds") return names;
  if (field === "colors") {
    return (
      <ul className="kit-offer-colors">
        {draft.colors?.map(({ name, hex }) => (
          <li key={hex + name}>
            <i style={{ backgroundColor: hex }} />
            {name}
          </li>
        ))}
      </ul>
    );
  }
  if (field === "tone") {
    const { rating, swearing, never = [] } = draft.tone ?? {};
    return [rating && `Rated ${rating}.`, swearing && `${SWEARING[swearing].words}.`, never.length > 0 && `Never shown: ${never.join(", ")}.`].filter(Boolean).join(" ");
  }
  if (field === "taglines") return draft.taglines?.map((line) => <p key={line}>{line}</p>);
  if (field === "bannedWords") return draft.bannedWords?.join(", ");
  return draft[field];
}
