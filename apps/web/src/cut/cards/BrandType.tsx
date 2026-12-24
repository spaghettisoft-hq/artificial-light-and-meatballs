import { kitOf } from "../../kit/kit-of";
import { same, useSelect } from "../../store";
import { Button } from "../../ui";
import { lookFor } from "../actions";
import type { Desk } from "../desk";
import type { Cut } from "../edit/shots";

/** For a cut from before its brand had a say in how words look. It never changes until he presses this. */
export function BrandType({ desk, cut }: { desk: Desk; cut: Cut }) {
  const look = useSelect((store) => lookFor(store, store.get("cut", cut.id)), same);
  const name = useSelect((store) => kitOf(store, store.get("project", cut.projectId)?.data).name);
  if (!look) return null;
  return (
    <Button look="quiet" onClick={() => desk.dress(look)}>
      Use {name}’s type
    </Button>
  );
}
