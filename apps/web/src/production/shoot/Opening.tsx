import "./shoot.css";
import { scenePicture } from "../../projects/film-facts";
import { priceAt } from "../../protocol";
import { unitOf } from "../../protocol/providers";
import { moveTo } from "../../shell/router";
import { useSelect, useStore } from "../../store";
import type { Shot } from "../../story/read";
import { Button } from "../../ui";
import { type Booking, useBooking } from "../booking";
import { shotName } from "../read";
import { providerName } from "../standing";
import { useIsSlow } from "../PriceBar";
import { planSentence } from "./plan";
import type { usePlan } from "./use-plan";
import { does } from "../../ui/is";

type OpeningProps = { booking: Booking; plan: ReturnType<typeof usePlan> };

/** The whole shoot as one sentence, one number and one press. */
export function Opening({ booking, plan }: OpeningProps) {
  const store = useStore();
  const { busy } = useBooking(booking);
  const { shots, takes, isThinking, price, refused, isAsking } = plan;
  const isSlow = useIsSlow(isThinking || isAsking);
  const isTooMuch = price?.left !== undefined && price.left < price.total;
  const sentence = isThinking ? "Going through the shots" : planSentence(shots.length, takes.size);
  const shoot = () => {
    if (price) void booking.approve(price.total, `Every scene Ready, as of change ${store.cursor ?? 0}`, "The whole film, from Production");
  };
  return (
    <section className="shoot-opening" aria-label="The shoot">
      <h2>{sentence}</h2>
      {refused ? (
        <div className="shoot-refused">
          <p>{refused}</p>
          <Button onClick={() => { booking.plan(shots.map(({ id }) => id), takes); void booking.price(); }}>Try again</Button>
        </div>
      ) : (
        <p className="shoot-price" data-asking={price ? undefined : ""} role="status">
          <strong className="data">{price ? priceAt(price.provider, price.total) : "Pricing"}</strong>
          <span>
            {!price && isSlow ? "The Mac that asks for prices isn’t answering. It may be asleep." : price?.left !== undefined && (isTooMuch ? `You have ${left(price.provider, price.left)} at ${providerName(price.provider)}, so this doesn’t fit.` : `You have ${left(price.provider, price.left)}`)}
          </span>
        </p>
      )}
      <Button look="primary" className="shoot-go" disabled={!price || isTooMuch || busy} onClick={shoot} {...does("Has the whole film shot. This is the yes to that price", { cost: price?.total ?? "unknown", unit: price && unitOf(price.provider) })}>Shoot the film</Button>
      <p className="shoot-then">ALM picks the better takes and puts the first cut together. You can close this meanwhile.</p>
      <ul className="shoot-shots" aria-label="Every shot">
        {shots.map((shot) => <Still key={shot.id} shot={shot} takes={takes.get(shot.id) ?? 1} />)}
      </ul>
      <Button look="quiet" onClick={() => moveTo({ open: "shots" })}>Change something first</Button>
      <p className="shoot-cap">That’s the most ALM may spend. If a take costs more than its price, it stops and tells you.</p>
    </section>
  );
}

/** Whole credits are close enough, and the price next to it says what they are. Dollars say so themselves. */
const left = (provider: string, hundredths: number): string => (unitOf(provider) === "credits" ? Math.floor(hundredths / 100).toLocaleString("en-US") : priceAt(provider, hundredths));

function Still({ shot, takes }: { shot: Shot; takes: number }) {
  const picture = useSelect((store) => scenePicture(store, shot.data.sceneId));
  const name = useSelect((store) => shotName(store, shot));
  return (
    <li aria-label={takes > 1 ? `${name}, two takes` : name}>
      {picture && <img src={picture} alt="" />}
      <span className="data">{name}</span>
      {takes > 1 && <b className="data">×{takes}</b>}
    </li>
  );
}
