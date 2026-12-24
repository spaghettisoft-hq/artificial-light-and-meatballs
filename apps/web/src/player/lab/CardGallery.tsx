import { type ReactElement, useLayoutEffect, useRef } from "react";
import { type Card, renderCard, setCardFrame } from "..";

const CARDS: Card[] = [
  { template: "line", text: { speaker: "Director", line: "Send the invitations." } },
  { template: "line", text: { speaker: "Narrator", line: "They had three days, two noodles and one take.", action: "Steam rises. Nobody moves." } },
  { template: "line", text: { speaker: "Narrator", line: "The International Department of Interpersonal Outreach and Togetherness Services keeps friends around the world from drifting apart, whether they like it or not." } },
  { template: "line", text: { action: "The ladle turns to face the camera." } },
  { template: "scene", text: { title: "The pot", action: "A kitchen at dawn. One burner is already on." } },
  { template: "title", text: { title: "We regret asking." } },
  { template: "title", text: { kicker: "Part two", title: "The Long Boil", subtitle: "A story in one pot" } },
  { template: "presents", text: {} },
  { template: "presents", text: { title: "The Long Boil" } },
  { template: "app", text: { app: "Noodle", title: "Dinner is ready", body: "Your meatballs have been waiting for eleven minutes.", button: "On my way", caption: "It always knows." } },
  { template: "lower-third", text: { name: "Moira Ladle", role: "Head of Sauce" }, background: "#3c4a52" },
  { template: "end", text: { title: "The Long Boil", tagline: "Lights. Camera. Al dente.", link: "example.com/boil", qr: "https://example.com/boil" } },
];

export function CardGallery(): ReactElement {
  return (
    <div className="lab-cards">
      {CARDS.map((card, index) => (
        <CardBox key={index} card={card} tall={false} />
      ))}
      {CARDS.map((card, index) => (
        <CardBox key={index} card={card} tall />
      ))}
    </div>
  );
}

function CardBox({ card, tall }: { card: Card; tall: boolean }): ReactElement {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const made = renderCard(card);
    setCardFrame(made, 48, 24);
    host.current?.replaceChildren(made);
  }, [card]);
  return <div ref={host} className="lab-card" style={{ aspectRatio: tall ? "9 / 16" : "16 / 9" }} data-tall={tall} />;
}
