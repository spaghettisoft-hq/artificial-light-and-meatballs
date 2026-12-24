import type { ReactNode } from "react";
import type { EntityOf } from "../protocol";
import { EditableText } from "../shell/EditableText";
import { useStore } from "../store";
import { Button } from "../ui";
import { Part } from "./Part";

type Character = EntityOf<"character">;
type Proposal = NonNullable<Character["data"]["proposals"]>[number];
type Taken = { [F in Proposal["field"]]?: NonNullable<Character["data"][F]> };
type WordField = Exclude<Proposal["field"], "catchphrases" | "neverSays">;

/** Words the crew found in his scripts. They wait beside the field until he takes them. */
export function Proposals({ character: { id, data }, field }: { character: Character; field: Proposal["field"] }) {
  const store = useStore();
  const { proposals = [] } = data;
  const answer = (label: string, one: Proposal, patch: Taken) =>
    store.change(label, (tx) =>
      tx.patch("character", id, { ...patch, proposals: proposals.filter((each) => each !== one) }),
    );
  const taken = ({ text }: Proposal): Taken => {
    if (field === "catchphrases" || field === "neverSays") return { [field]: [...(data[field] ?? []), text] };
    return { [field]: [data[field], text].filter(Boolean).join("\n") };
  };
  return proposals
    .filter((each) => each.field === field)
    .map((one) => (
      <aside key={one.id} className="sheet-proposal">
        <p>{one.text}</p>
        <Button onClick={() => answer("Use a suggestion", one, taken(one))}>Use this</Button>
        <Button look="quiet" onClick={() => answer("Turn down a suggestion", one, {})}>
          No
        </Button>
        <small>{one.author.name}</small>
      </aside>
    ));
}

export const hasProposal = ({ proposals = [] }: Character["data"], field: Proposal["field"]) => proposals.some((each) => each.field === field);

export const Field = ({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) => (
  <div data-wide={wide ? "" : undefined}>
    <h3>{title}</h3>
    {children}
  </div>
);

const WHO: readonly { field: WordField; title: string; asks: string }[] = [
  { field: "backstory", title: "Backstory", asks: "Where they come from" },
  { field: "wants", title: "Wants", asks: "What they are after" },
  { field: "mood", title: "Mood", asks: "How they usually feel" },
  { field: "relations", title: "To the others", asks: "Who they are to the others" },
];

export function Story({ character }: { character: Character }) {
  const { id, data } = character;
  const isEmpty = WHO.every(({ field }) => !data[field] && !hasProposal(data, field));
  return (
    <Part title="Who they are" isEmpty={isEmpty}>
      <div className="sheet-words">
        {WHO.map(({ field, title, asks }) => (
          <Field key={field} title={title} wide={field === "backstory"}>
            <EditableText kind="character" id={id} field={field} label={title} placeholder={asks} multiline />
            <Proposals character={character} field={field} />
          </Field>
        ))}
      </div>
    </Part>
  );
}
