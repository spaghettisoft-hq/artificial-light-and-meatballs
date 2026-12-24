import "../library/library.css";
import "../brands/brands.css";
import "./products.css";
import { useEffect, useRef, useState } from "react";
import { Front } from "../brands/Front";
import { CampaignPage } from "../campaigns/CampaignPage";
import { Campaigns } from "../campaigns/CampaignShelf";
import { Kit } from "../brands/Kit";
import { VersionMenu } from "../brands/VersionMenu";
import { rename } from "../brands/versions";
import { useWriter } from "../brands/writer";
import { Question } from "../clearing/Question";
import { openInKit } from "../clearing/sort";
import { runCommand } from "../shell/commands";
import { useDropTarget } from "../media";
import { newId } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { useKept } from "../shell/kept";
import { go, pageHref, usePageItem } from "../shell/router";
import { same, useSelect, useStore } from "../store";
import { Button, EmptyState, InlineText, MenuButton, WholeWords } from "../ui";
import { ChevronLeft, Ellipsis, Plus } from "../ui/icons";
import { AskFilms } from "./Ask";
import { FilmsBar } from "./FilmsBar";
import { addressIn, sendForIcon, setOwnIcon, useSearch } from "./icon";
import { ChoosePicture, IconCard, isPicture, usePastedPicture } from "./IconCard";
import { NewMark } from "./Mark";
import { isNeeded, makeProduct, NEW, type Product, productAt, removeProduct, versionAt } from "./products";
import { Shelf } from "./Shelf";
import { useFilmsPage } from "./use-films-page";
import { useShelves } from "./use-shelves";

/** One product: its films, then how it looks and talks. The address names the product, one version of its kit, or one of its campaigns. */
export default function ProductPage() {
  const item = usePageItem();
  const product = useSelect((each) => productAt(each, item));
  const campaign = useSelect((each) => each.get("campaign", item));
  const itsProduct = useSelect((each) => productAt(each, campaign?.data.productId));
  // Connected is not enough to say that something is gone. A new device has nothing yet.
  const isRead = useSelect((each) => each.status === "live" && each.cursor !== null);
  // The products are the shelves of Projects.
  useEffect(() => {
    if (!item) go("/projects", { replace: true });
  }, [item]);
  if (item === NEW) return <NewProduct />;
  if (campaign && itsProduct) return <CampaignPage key={campaign.id} campaign={campaign} product={itsProduct} />;
  if (product) return <Page key={product.id} product={product} versionId={item ?? product.id} />;
  if (!item || !isRead) return null;
  return (
    <div className="page product-page">
      <EmptyState line="This workspace isn’t here any more. Its projects are, under Projects." action={<Button onClick={() => go("/projects")}>See the projects</Button>} />
    </div>
  );
}

function Page({ product, versionId }: { product: Product; versionId: string }) {
  const store = useStore();
  const { shelves, total, filter, change, isMany, counts, isFiltered } = useShelves(product.id);
  const [shelf] = shelves;
  const isUsed = useSelect((each) => isNeeded(each, product));
  const { ref, field, selection, onKeyDown, first } = useFilmsPage(`product.${product.id}`, isMany);
  const page = useRef<HTMLDivElement>(null);
  const kit = versionAt(product, versionId);
  const writer = useWriter(product, kit);
  return (
    <div className="page product-page" ref={ref} onKeyDown={onKeyDown}>
      <div ref={page}>
        <header className="product-bar">
          <a className="product-back" href="/projects">
            <ChevronLeft />
            Projects
          </a>
          <VersionMenu product={product} kit={kit} />
          <Button aria-label="New idea" icon={<Plus />} onClick={() => runCommand("capture")}>
            New idea
          </Button>
          {total === 0 && !isUsed && (
            <MenuButton
              label="More for this workspace"
              icon={<Ellipsis />}
              align="end"
              items={[{ id: "delete", label: `Delete ${product.name}`, danger: true, onSelect: () => removeProduct(store, product) }]}
            />
          )}
        </header>
        <Front
          kit={kit}
          top={<IconCard product={product} />}
          name={<DraftText name={`product.${product.id}.name`} label="Workspace name" placeholder="Name the workspace" value={product.kit.data.name} onFinish={(name) => rename(store, product.kit, name)} />}
          line={kit.data.taglines?.[0]}
        />
        <LogoSearch product={product} />
        <Kit product={product} writer={writer} page={page} before={PROJECTS} isEmpty={total === 0} afterEnds={versionId === product.id && <Waiting product={product} />}>
          {/* First, because he comes to work on something nearly every day and changes the book once a month. */}
          <section className="workspace-projects" data-chapter="projects" aria-labelledby="workspace-projects">
            <Campaigns product={product} />
            <header>
              <h2 id="workspace-projects">Projects</h2>
              {(total > 1 || isFiltered) && <AskFilms filter={filter} onChange={change} counts={counts} canFind={isMany} field={field} onEnter={first} />}
            </header>
            {shelf ? (
              <Shelf shelf={shelf} selection={selection} rows={filter.query ? Number.POSITIVE_INFINITY : 1} hasName={false} more="All of them" />
            ) : (
              <p className="product-none">{total > 0 ? "Nothing by that name." : "Nothing made for it yet."}</p>
            )}
          </section>
        </Kit>
      </div>
      <FilmsBar selection={selection} />
    </div>
  );
}

const PROJECTS = [{ id: "projects", name: "Projects" }];

/** What nobody has said yes to yet. He can answer here, beside those files, and nothing hurries him. A film asks when it goes out. */
function Waiting({ product }: { product: Product }) {
  const problems = useSelect((each) => openInKit(each, product.kit.data), same);
  return problems.length > 0 && <Question title="Before a film with these goes out" problems={problems} isCalm />;
}

/** How the search for its logo is going, until there is one. */
function LogoSearch({ product }: { product: Product }) {
  const { isLooking, problem } = useSearch(product);
  if (!isLooking && !problem) return null;
  return (
    <p className="product-search" role="status">
      {isLooking ? "Looking for its logo…" : problem}
    </p>
  );
}

/** A name is all it takes. */
function NewProduct() {
  const store = useStore();
  const [name, setName] = useKept("product.new");
  const [address, setAddress] = useKept("product.new.address");
  const [picture, setPicture] = useState<File>();
  // Known from the start, so its color is its own while he is still typing the name.
  const [id] = useState(newId);
  const { over, target } = useDropTarget(({ files }) => setPicture((old) => files.find(isPicture) ?? old), "files");
  usePastedPicture(setPicture);
  const url = addressIn(address);
  const make = () => {
    if (!name.trim()) return;
    makeProduct(store, name.trim(), id);
    if (picture) setOwnIcon(store, id, picture);
    else if (url) void sendForIcon(store, id, url);
    setName("");
    setAddress("");
    go(pageHref("products", id), { replace: true });
  };
  return (
    <div className="page product-page" data-over={over ? "" : undefined} {...target}>
      <a className="product-back" href="/projects">
        <ChevronLeft />
        Projects
      </a>
      <header className="product-top">
        <NewMark id={id} name={name} picture={picture} />
        <h1>
          <WholeWords>
            <InlineText label="Workspace name" placeholder="Name the workspace" value={name} autoFocus onChange={setName} onSubmit={make} />
          </WholeWords>
        </h1>
      </header>
      <div className="product-logo">
        {picture ? (
          <Button look="quiet" onClick={() => setPicture(undefined)}>
            Use another logo
          </Button>
        ) : (
          <>
            <input
              type="text"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              aria-label="Its web address"
              placeholder="Its web address, to get the logo"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => event.key === "Enter" && make()}
            />
            <ChoosePicture label="or choose a picture" onPicture={setPicture} />
          </>
        )}
      </div>
      <Button look="primary" className="product-make" keys="enter" disabled={!name.trim()} onClick={make}>
        Start it
      </Button>
    </div>
  );
}
