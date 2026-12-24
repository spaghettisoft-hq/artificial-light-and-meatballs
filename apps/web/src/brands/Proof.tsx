import { posterOf, stillOf } from "../media";
import { proofTag } from "../kit/proof-tag";
import { useKitJob } from "../kit/use-kit-job";
import { pageHref } from "../shell/router";
import { useSelect } from "../store";
import { Button } from "../ui";

const KINDS = ["a person", "a place", "a card"] as const;

/** Three pictures ALM draws from the look alone. They prove it before a project depends on it. */
export function Proof({ productId, campaignId }: { productId: string; campaignId?: string }) {
  const { start, isGoing, message, problem } = useKitJob("proof", productId, campaignId);
  const tag = proofTag(campaignId ?? productId);
  // The newest of each kind. Older ones are still in the library.
  const pictures = useSelect((store) => {
    const all = store.list("asset").filter(({ data }) => data.tags.includes(tag) && posterOf(data) !== null).toSorted((a, b) => (a.id < b.id ? 1 : -1));
    return KINDS.flatMap((kind) => all.find(({ data }) => data.name.toLowerCase().includes(`, ${kind}`)) ?? []);
  });
  return (
    <div className="kit-proof">
      {pictures.length > 0 && (
        <ul data-old={isGoing ? "" : undefined}>
          {pictures.map(({ id, data }) => (
            <li key={id}>
              <a href={pageHref("library", id)} aria-label={data.name.replace(/\.\w+$/, "")}>
                <img src={stillOf(data) ?? ""} alt="" draggable={false} />
              </a>
            </li>
          ))}
        </ul>
      )}
      <p>
        <Button disabled={isGoing} onClick={() => void start()}>
          {isGoing ? "Drawing…" : pictures.length > 0 ? "Draw them again" : "Draw three test pictures"}
        </Button>
        <span role="status">{isGoing ? (message && message !== "Drawing" ? message : "A person, a place and a card. It takes a few minutes, and you don’t have to wait here.") : (problem ?? "They show what ALM makes of this look. They cost nothing.")}</span>
      </p>
    </div>
  );
}
