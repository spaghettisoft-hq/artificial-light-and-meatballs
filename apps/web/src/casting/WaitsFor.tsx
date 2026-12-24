import "./casting.css";
import { useCards } from "../cards/use-cards";
import { drawingOf } from "../production/drawing";
import { moveTo } from "../shell/router";
import { useStore } from "../store";
import type { Scene } from "../story/read";
import { BareButton } from "../ui/Button";
import { waitedFor } from "./people";

const list = new Intl.ListFormat("en", { type: "conjunction" });

/** On a scene without a picture: whom it waits for, and the way to them. */
export function WaitsFor({ scene }: { scene: Scene }) {
  const store = useStore();
  const people = useCards(() => (drawingOf(store, scene) ? [] : waitedFor(store, scene).map(({ id, data }) => ({ id, name: data.name }))));
  if (people.length === 0) return null;
  return (
    <BareButton type="button" className="waits-for" onClick={() => moveTo({ view: "casting", card: people[0]?.id })}>
      Waits for {list.format(people.map(({ name }) => name))}
      <b>Meet them</b>
    </BareButton>
  );
}
