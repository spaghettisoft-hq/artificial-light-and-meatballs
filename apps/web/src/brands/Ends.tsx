import { useState } from "react";
import { fullOf, posterOf } from "../media";
import type { DataOf, EntityOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { pageHref } from "../shell/router";
import { useEntity } from "../store";
import { IconButton, MenuButton } from "../ui";
import { BareButton } from "../ui/Button";
import { Ellipsis, Play, X } from "../ui/icons";
import { AddFile } from "./AddFile";
import { grounds, inkOn } from "./ink";
import type { KitProps } from "./Kit";
import { useKitFace } from "./use-kit-face";

export type EndCard = DataOf<"brand">["endCards"][number];

const saying = (card: EndCard) => ("text" in card ? card.text : card.assetId);

/** How its projects open and how they end, playing, and the other cards they can end with. */
export function Ends({ kit, readOnly, write }: KitProps) {
  const { data, id } = kit;
  const { intro, endCards } = data;
  const outro = data.outro ?? endCards[0];
  const others = endCards.filter((card) => !outro || saying(card) !== saying(outro));
  const without = (card: EndCard) => endCards.filter((each) => saying(each) !== saying(card));
  const rewrite = (card: EndCard, text: string) => endCards.map((each) => (saying(each) === saying(card) ? { text } : each)).filter(saying);
  const takeOut = (label: string, onPress: () => void) => !readOnly && <IconButton label={label} icon={<X />} onClick={onPress} />;
  return (
    <section className="kit-end" aria-label="Intro and outro">
      <div className="kit-ends">
        {(intro || !readOnly) && (
          <div>
            <h2>Intro</h2>
            {intro ? (
              <div className="kit-end-one">
                <Card card={intro} kit={kit} readOnly={readOnly} onChange={(text) => write("Edit the intro", { intro: text ? { text } : null })} />
                {takeOut("Take the intro out", () => write("Take out the intro", { intro: null }))}
              </div>
            ) : (
              <NewCard name={`kit.${id}.intro`} label="Choose an intro" writing="Write an intro" hint="The words it opens with, or a clip" chosen={[]} onAdd={(card) => write("Choose an intro", { intro: card })} />
            )}
          </div>
        )}
        {(outro || !readOnly) && (
          <div>
            <h2>Outro</h2>
            {outro ? (
              <div className="kit-end-one">
                <Card card={outro} kit={kit} readOnly={readOnly} onChange={(text) => write("Edit the outro", { outro: text ? { text } : null, endCards: rewrite(outro, text) })} />
                {takeOut("Take the outro out", () => write("Take out the outro", { outro: null, endCards: without(outro) }))}
              </div>
            ) : (
              <NewCard name={`kit.${id}.outro`} label="Choose an outro" writing="Write an outro" hint="The words it ends with, or a clip" chosen={[]} onAdd={(card) => write("Choose an outro", { outro: card, endCards: [card] })} />
            )}
          </div>
        )}
      </div>
      {outro && (others.length > 0 || !readOnly) && (
        <>
          <h3>{others.length > 0 ? "It can also end with" : "Another way to end"}</h3>
          <ul>
            {others.map((card) => (
              <li key={saying(card)}>
                <Card card={card} kit={kit} readOnly={readOnly} onChange={(text) => write("Edit an end card", { endCards: rewrite(card, text) })} />
                {!readOnly && (
                  <MenuButton
                    label="More for this end card"
                    icon={<Ellipsis />}
                    align="end"
                    items={[
                      // The one it had stays, as one of the others.
                      { id: "outro", label: "Make it the outro", onSelect: () => write("Choose the outro", { outro: card, endCards: [outro, ...without(outro)] }) },
                      { id: "remove", label: "Take it out", onSelect: () => write("Take out an end card", { endCards: without(card) }) },
                    ]}
                  />
                )}
              </li>
            ))}
            {!readOnly && (
              <li>
                {/* The outro it has now stays that, wherever it stands in the list. */}
                <NewCard name={`kit.${id}.card`} label="Choose an end card" writing="Write an end card" hint="Another one" chosen={endCards.map(saying)} onAdd={(card) => write("Add an end card", { endCards: [...endCards, card], outro })} />
              </li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}

type NewCardProps = { name: string; label: string; writing: string; hint: string; chosen: readonly string[]; onAdd: (card: EndCard) => void };

export function NewCard({ name, label, writing, hint, chosen, onAdd }: NewCardProps) {
  return (
    <div className="kit-end-new">
      <DraftText adds name={name} label={writing} placeholder={hint} value="" onFinish={(text) => onAdd({ text })} />
      <AddFile label={label} chosen={chosen} onAdd={(assetId) => onAdd({ assetId })} />
    </div>
  );
}

type CardProps = { card: EndCard; kit: EntityOf<"brand">; readOnly: boolean; onChange: (text: string) => void };

/** A file from the library, or words set in the brand's own type. A clip plays right here. */
export function Card({ card, kit, readOnly, onChange }: CardProps) {
  const asset = useEntity("asset", "assetId" in card ? card.assetId : undefined);
  const face = useKitFace(kit.data.fonts[0]);
  const [isPlaying, setPlaying] = useState(false);
  if ("assetId" in card) {
    // Its file is gone or not here yet. The id would mean nothing to anybody.
    if (!asset) return <div className="end-card" />;
    const poster = posterOf(asset.data);
    const source = fullOf(asset.data);
    if (asset.data.media === "video" && source) {
      return (
        <div className="end-card">
          {isPlaying ? (
            <video src={source} aria-label={asset.data.name} controls autoPlay playsInline {...(poster && { poster })} />
          ) : (
            <BareButton type="button" aria-label={`Play ${asset.data.name}`} onClick={() => setPlaying(true)}>
              {poster && <img src={poster} alt="" draggable={false} />}
              <span className="end-card-play">
                <Play />
              </span>
            </BareButton>
          )}
        </div>
      );
    }
    return (
      <a className="end-card" href={pageHref("library", asset.id)} aria-label={asset.data.name}>
        {poster && <img src={poster} alt="" />}
      </a>
    );
  }
  const [, ground] = grounds(kit.data.colors);
  return (
    <div className="end-card end-card-words" style={{ backgroundColor: ground, color: ground.startsWith("#") ? inkOn(ground) : undefined, ...face }}>
      <DraftText name={`kit.${kit.id}.card.${card.text}`} label="End card" value={card.text} readOnly={readOnly} onFinish={onChange} />
    </div>
  );
}
