import { useState } from "react";
import { shapeOf, stillOf } from "../media";
import type { EntityOf } from "../protocol";
import { useSelect } from "../store";
import { Button } from "../ui";
import { decidedFront, decideFront } from "./front-choice";
import { useLookId } from "./in-look";
import { usePlacing } from "./placing";
import { viewsOf } from "./sheet";

type Asset = EntityOf<"asset">;
type Fronts = { now: Asset; newer: Asset };

/**
 * The front he approved and a newer one that waits behind it, until he has chosen. Everything is made from the
 * front, so that comes first. Ids go up with time. A photo is only there to compare with.
 */
export function useNewerFront({ id, data }: EntityOf<"character">): { fronts: Fronts | undefined; keep: () => void } {
  const lookId = useLookId();
  const [, again] = useState(0);
  const decided = decidedFront(id, lookId);
  const front = viewsOf(data).find(({ place }) => place === "front");
  const now = useSelect((each) => each.get("asset", front?.assetId));
  const waiting = useSelect((each) => (front?.candidateIds ?? []).flatMap((one) => each.get("asset", one) ?? []));
  const [newer] = waiting.filter((one) => now && one.id > now.id && one.id > decided && !one.data.photoOfPerson).toSorted((a, b) => (a.id < b.id ? 1 : -1));
  const keep = () => {
    decideFront(id, lookId, data);
    again((n) => n + 1);
  };
  return { fronts: now && newer ? { now, newer } : undefined, keep };
}

/** Both side by side. */
export function NewerFront({ fronts: { now, newer }, name, onKeep }: { fronts: Fronts; name: string; onKeep: () => void }) {
  const { put } = usePlacing();
  const all = [
    { asset: newer, title: "The new one", choose: () => put({ place: "front" }, [newer.id]) },
    { asset: now, title: "The one you have", choose: onKeep },
  ];
  return (
    <section className="new-face newer-front" aria-label={`Which one is ${name}`}>
      <p>There is a newer front of {name}. Which one is it? Everything else is made to match it.</p>
      <ul>
        {all.map(({ asset, title, choose }) => (
          <li key={asset.id}>
            <img src={stillOf(asset.data) ?? ""} alt={title} style={{ aspectRatio: shapeOf(asset.data) }} />
            <p>
              <span>{title}</span>
              <Button aria-label={`Use ${title.toLowerCase()}`} onClick={choose}>Use this one</Button>
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
