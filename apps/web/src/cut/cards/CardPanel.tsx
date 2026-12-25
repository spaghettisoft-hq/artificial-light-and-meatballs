import { useLayoutEffect, useRef } from "react";
import { mediaUrl } from "../../media";
import { fitCard, renderCard } from "../../player";
import type { CardLook } from "../../player/cards/look";
import { useCardLook } from "../../player/cards/use-look";
import { newId } from "../../protocol";
import { kitOf } from "../../kit/kit-of";
import { useEntity, useSelect, useStore } from "../../store";
import { BareButton } from "../../ui/Button";
import type { Desk } from "../desk";
import { restyle, sectionFor } from "../edit/moves";
import { bannedIn, type CardSection, dress, isWearing, slotsOf, type Style, stylesOf, wordsOf } from "./styles";

/** How a card looks, from the film's brand. The words are typed on the picture. */
export function CardPanel({ desk, projectId, card }: { desk: Desk; projectId: string; card: CardSection }) {
  const store = useStore();
  const kit = useSelect((each) => kitOf(each, each.get("project", projectId)?.data).brand)?.data;
  const styles = stylesOf(kit);
  const look = useCardLook({ look: useEntity("cut", desk.cut?.id)?.data.look });
  const banned = bannedIn(wordsOf(card), kit?.bannedWords ?? []);
  const second = slotsOf(card.template)[1];

  const wear = (style: Style) => {
    const asset = store.get("asset", style.assetId)?.data;
    const made = style.assetId && asset ? sectionFor(style.assetId, asset, desk.fps) : null;
    desk.change(`Make it “${style.name}”`, (edit) =>
      restyle(edit, card.id, (section) => {
        if (made) return { ...made, id: newId(), frames: section.frames, ...(section.sceneId && { sceneId: section.sceneId }) };
        return section.type === "card" ? dress(section, style) : section;
      }),
    );
  };
  return (
    <>
      {banned.length > 0 && (
        <p className="card-banned" role="status">
          {banned.map((word) => `“${word}”`).join(" and ")} {banned.length === 1 ? "is a word" : "are words"} {kit?.name} doesn’t use.
        </p>
      )}
      <ul className="card-styles" aria-label="Card styles">
        {styles.map((style) => (
          <li key={style.id}>
            <BareButton type="button" aria-label={style.name} aria-pressed={isWearing(card, style)} data-tip={style.name} onClick={() => wear(style)}>
              <Sample style={style} card={card} look={look} />
            </BareButton>
          </li>
        ))}
      </ul>
      {second && kit && kit.claims.length > 0 && !card.text[second]?.trim() && (
        <ul className="card-claims" aria-label="Claims this brand may make">
          {kit.claims.map((claim) => (
            <li key={claim}>
              <BareButton
                type="button"
                onClick={() => desk.change("Add a claim", (edit) => restyle(edit, card.id, (section) => (section.type === "card" ? { ...section, text: { ...section.text, [second]: claim } } : section)))}
              >
                {claim}
              </BareButton>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The card itself, small, with his own words on it. */
function Sample({ style, card, look }: { style: Style; card: CardSection; look: CardLook | undefined }) {
  const host = useRef<HTMLSpanElement>(null);
  const store = useStore();
  const dressed = dress(card, style);
  const drawing = JSON.stringify([look, dressed.template, dressed.text, dressed.logoAssetId, style.assetId]);
  useLayoutEffect(() => {
    const urlOf = (id: string | undefined) => {
      const asset = store.get("asset", id)?.data;
      return asset && mediaUrl(asset.derived.proxy ?? asset.sha256);
    };
    const logo = urlOf(dressed.logoAssetId);
    const background = urlOf(style.assetId);
    const text = wordsOf(dressed).some((word) => word.trim()) || style.assetId ? dressed.text : { ...dressed.text, [slotsOf(dressed.template)[0] ?? "title"]: "Aa" };
    const made = renderCard({ template: dressed.template, text: style.assetId ? {} : text }, { ...(logo && { logo }), ...(background && { background }) }, look);
    host.current?.replaceChildren(made);
    fitCard(made);
  }, [drawing, look]);
  return <span ref={host} className="card-sample" aria-hidden="true" />;
}
