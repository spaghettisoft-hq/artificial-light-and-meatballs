import "../brands/brands.css";
import "../products/products.css";
import "./campaigns.css";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Company } from "../brands/Company";
import { Card, type EndCard, NewCard } from "../brands/Ends";
import { Front } from "../brands/Front";
import { Proof } from "../brands/Proof";
import { Taglines } from "../brands/Taglines";
import { Tone } from "../brands/Tone";
import { type Kit, kitOfCampaign } from "../kit/kit-of";
import { useKitJob } from "../kit/use-kit-job";
import { posterOf } from "../media";
import type { Product } from "../products/products";
import { Shelf } from "../products/Shelf";
import { FilmsBar } from "../products/FilmsBar";
import { useFilmsPage } from "../products/use-films-page";
import { useShelves } from "../products/use-shelves";
import type { PatchOf } from "../protocol";
import { runCommand } from "../shell/commands";
import { EditableText } from "../shell/EditableText";
import { pageHref } from "../shell/router";
import { same, useSelect, useStore } from "../store";
import { Button, IconButton, MenuButton } from "../ui";
import { ChevronLeft, Ellipsis, Plus, X } from "../ui/icons";
import { type Campaign, campaignsOf, isUsed, removeCampaign } from "./campaigns";
import { groundOf } from "./CampaignShelf";

/** Texts a campaign can say itself. Its look goes after the workspace's, and any other takes its place. */
const TEXTS = {
  look: { title: "Look", placeholder: "What is different from the usual look" },
  voice: { title: "Voice", placeholder: "How it talks here" },
  humor: { title: "What’s funny here", placeholder: "What is funny in this one, and what isn’t" },
  serious: { title: "When it’s serious", placeholder: "When nobody makes a joke" },
} as const;
type Text = keyof typeof TEXTS;
const LISTS = { taglines: "Taglines", castIds: "Cast", placeIds: "Places", outro: "Outro" } as const;
type List = keyof typeof LISTS;
type Part = Text | List;
const PARTS = [...Object.keys(TEXTS), ...Object.keys(LISTS)] as Part[];
const titleOf = (part: Part): string => (part in TEXTS ? TEXTS[part as Text].title : LISTS[part as List]);

const isSaid = (value: unknown): boolean => (typeof value === "string" ? value.trim() !== "" : Array.isArray(value) ? value.length > 0 : value !== undefined);

/** A campaign: what it does differently, large, and what it takes from its workspace, quietly under it. */
export function CampaignPage({ campaign, product }: { campaign: Campaign; product: Product }) {
  const store = useStore();
  const { id, data } = campaign;
  const above = product.name;
  const kit = useSelect((each) => kitOfCampaign(each, product.id, campaign), same);
  const usual = useSelect((each) => kitOfCampaign(each, product.id), same);
  const index = useSelect((each) => Math.max(0, campaignsOf(each, product.id).findIndex((one) => one.id === id)));
  const isKept = useSelect((each) => isUsed(each, id));
  const { shelves } = useShelves(product.id, id);
  const [shelf] = shelves;
  const { ref, selection, onKeyDown } = useFilmsPage(`campaign.${id}`, false);
  const { isGoing, problem, start } = useKitJob("kit", product.id, id);
  const write = (label: string, patch: PatchOf<"campaign">) => void store.change(label, (tx) => tx.patch("campaign", id, patch));

  /** What he opened to say it himself. It stays while he is here, or emptying it would take it away under his caret. */
  const [opened, setOpened] = useState<readonly Part[]>([]);
  const [seen] = useState(() => new Set<Part>());
  for (const part of PARTS) if (isSaid(data[part]) || opened.includes(part)) seen.add(part);
  const has = (part: Part) => seen.has(part);
  const book = useRef<HTMLDivElement>(null);
  const last = opened.at(-1);
  useEffect(() => {
    if (last) book.current?.querySelector<HTMLElement>(`[data-part="${last}"] :is(textarea, input, button:not([data-back]))`)?.focus();
  }, [last]);
  const open = (part: Part) => {
    // Its own cast takes the place of the usual one, so he starts from that and changes it.
    if (part === "castIds" || part === "placeIds") {
      // Somebody he deleted is still named in the kit, and can't be named anew.
      const here = usual[part].filter((each) => store.get(part === "castIds" ? "character" : "set", each));
      if (here.length > 0) write(`Give ${data.name} its own ${LISTS[part].toLowerCase()}`, { [part]: here });
    }
    setOpened([...opened, part]);
  };
  const giveBack = (part: Part) => {
    seen.delete(part);
    setOpened(opened.filter((each) => each !== part));
    write(`Take ${titleOf(part).toLowerCase()} from ${above}`, { [part]: null });
  };
  /** One thing it says itself, with the way back. */
  const own = (part: Part, body: ReactNode) => (
    <section key={part} className={part in TEXTS ? `kit-${part}` : undefined} data-part={part} aria-labelledby={`campaign-${part}`}>
      <header>
        <h2 id={`campaign-${part}`}>{titleOf(part)}</h2>
        {(isSaid(data[part]) || isSaid(usual[part])) && (
          <Button look="quiet" data-back="" onClick={() => giveBack(part)}>
            {isSaid(usual[part]) ? `Use ${above}’s` : "Take it out"}
          </Button>
        )}
      </header>
      {body}
    </section>
  );
  const taken = PARTS.filter((part) => !has(part));

  return (
    <div className="page product-page campaign-page" ref={ref} onKeyDown={onKeyDown}>
      <header className="product-bar">
        <a className="product-back" href={pageHref("products", product.id)}>
          <ChevronLeft />
          {above}
        </a>
        <Button aria-label="New idea" icon={<Plus />} onClick={() => runCommand("capture")}>
          New idea
        </Button>
        <MenuButton
          label="More for this campaign"
          icon={<Ellipsis />}
          align="end"
          items={[
            { id: "remove", label: isKept ? `Put ${data.name} away` : `Delete ${data.name}`, danger: !isKept, onSelect: () => removeCampaign(store, campaign, product) },
          ]}
        />
      </header>
      <Front
        small
        kit={product.kit}
        ground={groundOf(product.kit.data, index)}
        name={<EditableText kind="campaign" id={id} field="name" label="Campaign name" placeholder="Name the campaign" />}
        line={<EditableText kind="campaign" id={id} field="brief" label="What it is for" placeholder="What is it for?" multiline />}
      />
      {shelf && (
        <section className="workspace-projects" aria-labelledby="campaign-projects">
          <header>
            <h2 id="campaign-projects">Projects</h2>
          </header>
          <Shelf shelf={shelf} selection={selection} rows={1} hasName={false} more="All of them" />
        </section>
      )}
      <div className="kit campaign-own" ref={book}>
        {(isGoing || problem) && (
          <p className="campaign-filling" role="status">
            {isGoing ? "ALM is filling in the rest from your sentence. You can write in it meanwhile." : problem}
            {problem && !isGoing && (
              <Button look="quiet" onClick={() => void start()}>
                Try again
              </Button>
            )}
          </p>
        )}
        <section className="kit-tone" aria-labelledby="campaign-tone">
          <h2 id="campaign-tone">How far it goes</h2>
          <Tone name={`campaign.${id}`} tone={data.tone ?? {}} above={{ name: above, tone: usual.tone }} readOnly={false} onChange={(label, tone) => write(label, { tone: Object.keys(tone).length > 0 ? tone : null })} />
        </section>
        {(Object.keys(TEXTS) as Text[]).filter(has).map((part) =>
          own(
            part,
            <>
              {part === "look" && usual.look && <p className="campaign-before">After {above}’s own: {usual.look}</p>}
              <EditableText kind="campaign" id={id} field={part} label={TEXTS[part].title} placeholder={TEXTS[part].placeholder} multiline />
              {part === "look" && <Proof productId={product.id} campaignId={id} />}
            </>,
          ),
        )}
        {has("taglines") && own("taglines", <Taglines name={`campaign.${id}`} kit={product.kit} lines={data.taglines ?? []} readOnly={false} onChange={(label, taglines) => write(label, { taglines })} />)}
        {has("castIds") && own("castIds", <Company kind="character" ids={data.castIds ?? []} readOnly={false} onChange={(label, castIds) => write(label, { castIds })} />)}
        {has("placeIds") && own("placeIds", <Company kind="set" ids={data.placeIds ?? []} readOnly={false} onChange={(label, placeIds) => write(label, { placeIds })} />)}
        {has("outro") && own("outro", <Outro product={product} outro={data.outro} id={id} write={write} />)}
        {taken.length > 0 && (
          <section className="campaign-taken" aria-labelledby="campaign-taken">
            <h2 id="campaign-taken">From {above}</h2>
            <dl>
              {taken.map((part) => (
                <div key={part}>
                  <dt>{titleOf(part)}</dt>
                  <dd>
                    <Taken part={part} kit={kit} />
                  </dd>
                  <Button look="quiet" aria-label={`Change ${titleOf(part).toLowerCase()} here`} onClick={() => open(part)}>
                    Change it here
                  </Button>
                </div>
              ))}
            </dl>
            <p>Its logo, colors, type and sounds are always {above}’s. A change there is a change here.</p>
          </section>
        )}
      </div>
      <FilmsBar selection={selection} />
    </div>
  );
}

function Outro({ product, outro, id, write }: { product: Product; outro: EndCard | undefined; id: string; write: (label: string, patch: PatchOf<"campaign">) => void }) {
  if (!outro) return <NewCard name={`campaign.${id}.outro`} label="Choose an outro" writing="Write an outro" hint="The words it ends with, or a clip" chosen={[]} onAdd={(card) => write("Choose the outro", { outro: card })} />;
  return (
    <div className="kit-end-one">
      <Card card={outro} kit={product.kit} readOnly={false} onChange={(text) => write("Edit the outro", { outro: text ? { text } : null })} />
      <IconButton label="Take the outro out" icon={<X />} onClick={() => write("Take out the outro", { outro: null })} />
    </div>
  );
}

/** What it takes from its workspace, small enough to pass over. */
function Taken({ part, kit }: { part: Part; kit: Kit }) {
  const names = useSelect((store) => (part === "castIds" ? kit.castIds.map((id) => store.get("character", id)?.data.name) : part === "placeIds" ? kit.placeIds.map((id) => store.get("set", id)?.data.name) : []).filter(Boolean).join(", "));
  const card = useSelect((store) => {
    const asset = part === "outro" && kit.outro && "assetId" in kit.outro ? store.get("asset", kit.outro.assetId) : undefined;
    return asset && posterOf(asset.data);
  });
  if (card) return <img src={card} alt="Its outro" />;
  const text = part === "outro" ? (kit.outro && "text" in kit.outro ? kit.outro.text : "") : part === "taglines" ? kit.taglines.join(" ") : part === "castIds" || part === "placeIds" ? names : kit[part];
  return text ? <span>{text}</span> : <span data-none="">Nothing said there either</span>;
}
