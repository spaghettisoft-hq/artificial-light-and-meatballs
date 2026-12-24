import "./campaigns.css";
import { kitOfCampaign } from "../kit/kit-of";
import type { Product } from "../products/products";
import { useKept } from "../shell/kept";
import { go, pageHref } from "../shell/router";
import { useSelect, useStore } from "../store";
import { InlineText } from "../ui";
import { inkOn } from "../brands/ink";
import { useKitFace } from "../brands/use-kit-face";
import { type Campaign, campaignsOf, makeCampaign } from "./campaigns";
import { is } from "../ui/is";

/** Each campaign on a color of the brand that isn't the front's. */
export function groundOf({ colors }: Product["kit"]["data"], index: number): string | undefined {
  const [first, ...rest] = colors;
  return (rest.length > 0 ? rest[index % rest.length] : first)?.hex;
}

/** The campaigns of a workspace, and a line that starts one. */
export function Campaigns({ product }: { product: Product }) {
  const store = useStore();
  const campaigns = useSelect((each) => campaignsOf(each, product.id));
  // It waits here, half written, until he sends it. Leaving the line starts nothing.
  const [sentence, setSentence] = useKept(`campaign.new.${product.id}`);
  const start = () => {
    const id = makeCampaign(store, product.id, sentence);
    if (!id) return;
    setSentence("");
    go(pageHref("products", id));
  };
  const { look, voice, humor } = product.kit.data;
  // A campaign says what is different, so there has to be something first.
  if (campaigns.length === 0 && !look && !voice && !humor) return null;
  return (
    <section className="campaigns" aria-label="Campaigns">
      {campaigns.length > 0 && (
        <ul>
          {campaigns.map((campaign, index) => (
            <li key={campaign.id}>
              <Card campaign={campaign} product={product} ground={groundOf(product.kit.data, index)} />
            </li>
          ))}
        </ul>
      )}
      <div className="campaign-new">
        <InlineText label="Start a campaign" placeholder={campaigns.length > 0 ? "Start another campaign" : "Start a campaign: Talk to your Grandma: PG, nobody smokes or swears"} value={sentence} onChange={setSentence} onSubmit={start} />
      </div>
    </section>
  );
}

function Card({ campaign, product, ground }: { campaign: Campaign; product: Product; ground: string | undefined }) {
  const face = useKitFace(product.kit.data.fonts[0]);
  const rating = useSelect((store) => kitOfCampaign(store, product.id, campaign).tone.rating);
  const count = useSelect((store) => store.list("project").filter(({ data }) => data.campaignId === campaign.id && !data.archived).length);
  const { name, brief } = campaign.data;
  return (
    <a {...is("campaign", campaign.id)} className="campaign-card" href={pageHref("products", campaign.id)} style={ground ? { backgroundColor: ground, color: inkOn(ground) } : undefined}>
      <b style={face}>{name}</b>
      {brief && <span>{brief}</span>}
      <small>
        {rating && <i>{rating}</i>}
        {count === 1 ? "1 project" : count > 0 ? `${count} projects` : "No projects yet"}
      </small>
    </a>
  );
}
