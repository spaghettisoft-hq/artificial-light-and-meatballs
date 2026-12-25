import { useId } from "react";
import type { Campaign } from "../campaigns/campaigns";
import { kitGaps } from "../products/kit-words";
import { ProductMark } from "../products/Mark";
import type { Product } from "../products/products";
import type { DataOf } from "../protocol";
import { pageHref } from "../shell/router";
import { AskWord, Button, KeyHint } from "../ui";
import type { MenuItem } from "../ui";
import { BareButton } from "../ui/Button";
import { ArrowRight } from "../ui/icons";

type FilmType = DataOf<"project">["type"];
const AN: Record<FilmType, string> = { commercial: "A commercial", presentation: "A talk", image: "An image", meme: "A meme" };
const TYPES: readonly FilmType[] = ["commercial", "presentation", "image", "meme"];

/** "Whistle-Stop, Talk to your Grandma" */
export const nameOf = (product: Product, campaign: Campaign | undefined): string => (campaign ? `${product.name}, ${campaign.data.name}` : product.name);

type PageFootProps = {
  type: FilmType;
  /** A film that is there already stays what it is. */
  onType?: (type: FilmType) => void;
  product: Product | undefined;
  campaign?: Campaign | undefined;
  /** What it can be for. None when there is nothing to choose from. */
  products?: readonly MenuItem[];
  /** The writers may see it, and can do something with it. */
  canStart: boolean;
  /** His text reads like a script already. */
  isScript: boolean;
  /** What the button says. Without it there is none. */
  act: string | undefined;
  onAct: () => void;
  onKeep?: () => void;
  /** Where he came from, once somebody has begun on it. */
  back?: { label: string; onBack: () => void } | undefined;
  onScript: () => void;
};

/** Under a page of idea: what it will be, what the writers don't know yet, and what he can do with it. */
export function PageFoot({ type, onType, product, campaign, products = [], canStart, isScript, act, onAct, onKeep, back, onScript }: PageFootProps) {
  const gaps = canStart && product ? kitGaps(product) : undefined;
  const why = useId();
  return (
    <footer className="idea-foot">
      <div className="idea-facts">
        <div className="ask-words">
          {onType ? <AskWord text={AN[type]} set={false} label="What it will be" items={TYPES.map((each) => ({ id: each, label: AN[each], checked: each === type, onSelect: () => onType(each) }))} /> : AN[type]}
          {products.length === 0 && product && ` for ${nameOf(product, campaign)}`}
          {products.length > 0 && (
            <>
              {" "}
              <AskWord mark={product && <ProductMark product={product} />} text={product ? `for ${nameOf(product, campaign)}` : "for no workspace yet"} set={false} label="What it is for" items={products} />
            </>
          )}
        </div>
        {gaps && product && (
          <p className="idea-gaps">
            {gaps.words} <a href={pageHref("products", product.id)}>Tell them</a>
          </p>
        )}
        {canStart && isScript && (
          <p className="idea-gaps">
            <BareButton type="button" aria-describedby={why} onClick={onScript}>
              Use it as the script
            </BareButton>
            <span id={why}>: your words go straight to scenes, without the writers and the editor.</span>
          </p>
        )}
      </div>
      {(act || back) && <div className="idea-acts">
        {back && (
          <Button look="quiet" onClick={back.onBack}>
            {back.label}
          </Button>
        )}
        {canStart && onKeep && (
          <Button look="quiet" onClick={onKeep}>
            Keep for later
          </Button>
        )}
        {act && (
          <BareButton type="button" className="idea-send" onClick={onAct}>
            {act}
            <KeyHint keys="mod+enter" />
            <ArrowRight />
          </BareButton>
        )}
      </div>}
    </footer>
  );
}
