import { StatusWord } from "../ui";
import { BareButton } from "../ui/Button";
import { RIGHTS, type Rights } from "./rights";

type RightsChoiceProps = {
  /** Nothing is current when several files disagree. */
  value?: Rights | undefined;
  onChoose: (rights: Rights) => void;
  /** Says what each one means, for a place with room. */
  explain?: boolean;
};

/** Four words. One click sets one, and 1 to 4 do the same from the keyboard. */
export function RightsChoice({ value, onChoose, explain = false }: RightsChoiceProps) {
  return (
    <div className="rights-choice" role="group" aria-label="Rights" data-explain={explain ? "" : undefined}>
      {RIGHTS.map((each, index) => (
        <BareButton
          key={each.value}
          type="button"
          aria-pressed={each.value === value}
          data-tip={explain ? undefined : each.means}
          data-tip-keys={explain ? undefined : String(index + 1)}
          data-tip-side="top"
          onClick={() => onChoose(each.value)}
        >
          <StatusWord status={each.label} />
          {explain && <small>{each.means}</small>}
        </BareButton>
      ))}
    </div>
  );
}
