import { campaignsOf } from "../campaigns/campaigns";
import { useSelect } from "../store";
import { AskField, AskWord } from "../ui";
import { ProductMark } from "./Mark";
import type { Product } from "./products";
import { type Filter, type Kind, NONE, type Sort } from "./shelves";

export const KINDS: Record<Kind, string> = { commercial: "Videos and films", presentation: "Talks", image: "Images", meme: "Memes" };
const SORTS: Record<Sort, { words: string; label: string }> = {
  worked: { words: "last worked on first", label: "Last worked on" },
  newest: { words: "newest first", label: "Newest" },
  name: { words: "by name", label: "Name" },
};

type AskProps = {
  filter: Filter;
  onChange: (update: Partial<Filter>) => void;
  /** None on a product's own page. */
  products?: readonly Product[];
  counts: { kinds: ReadonlyMap<Kind, number>; products: ReadonlyMap<string, number> };
  /** There are enough to search by title. */
  canFind: boolean;
  field: React.RefObject<HTMLInputElement | null>;
  onEnter: () => void;
};

/** Which films to show, as a search and a sentence: "Memes for Whistle-Stop, last worked on first". */
export function AskFilms({ filter, onChange, products, counts, canFind, field, onEnter }: AskProps) {
  const { query, product, kind, sort } = filter;
  const chosen = products?.find(({ id }) => id === product);
  const campaigns = useSelect((store) => campaignsOf(store, product ?? undefined));
  const campaign = campaigns.find(({ id }) => id === filter.campaign);
  const loose = counts.products.get(NONE) ?? 0;
  return (
    <div className="ask">
      {canFind && <AskField ref={field} label="Find a project" placeholder="Find a project" value={query} onChange={(next) => onChange({ query: next })} onEnter={onEnter} />}
      <div className="ask-words">
        <AskWord
          text={kind ? KINDS[kind] : "Everything"}
          set={kind !== null}
          label="Kind"
          items={[
            { id: "all", label: "Everything", checked: kind === null, onSelect: () => onChange({ kind: null }) },
            ...(Object.keys(KINDS) as Kind[]).map((each) => ({ id: each, label: KINDS[each], detail: String(counts.kinds.get(each) ?? 0), checked: kind === each, onSelect: () => onChange({ kind: each }) })),
          ]}
        />
        {products && (
          <>
            {" "}
            <AskWord
              mark={chosen && <ProductMark product={chosen} />}
              text={chosen ? `for ${chosen.name}` : product === NONE ? "in no workspace" : "in every workspace"}
              set={product !== null}
              label="Workspace"
              items={[
                { id: "all", label: "Every workspace", checked: product === null, onSelect: () => onChange({ product: null }) },
                ...products.map((each) => ({ id: each.id, label: each.name, icon: <ProductMark product={each} />, detail: String(counts.products.get(each.id) ?? 0), checked: product === each.id, onSelect: () => onChange({ product: each.id }) })),
                ...(loose > 0 ? [{ id: NONE, label: "No workspace", detail: String(loose), checked: product === NONE, onSelect: () => onChange({ product: NONE }) }] : []),
              ]}
            />
          </>
        )}
        {campaigns.length > 0 && (
          <>
            {" "}
            <AskWord
              text={campaign ? `in ${campaign.data.name}` : "in every campaign"}
              set={campaign !== undefined}
              label="Campaign"
              items={[
                { id: "all", label: "Every campaign", checked: !campaign, onSelect: () => onChange({ campaign: null }) },
                ...campaigns.map((each) => ({ id: each.id, label: each.data.name, checked: each.id === filter.campaign, onSelect: () => onChange({ campaign: each.id }) })),
              ]}
            />
          </>
        )}
        {", "}
        <AskWord
          text={SORTS[sort].words}
          set={sort !== "worked"}
          label="Order"
          items={(Object.keys(SORTS) as Sort[]).map((each) => ({ id: each, label: SORTS[each].label, checked: sort === each, onSelect: () => onChange({ sort: each }) }))}
        />
      </div>
    </div>
  );
}
