import "./shoot.css";
import { scenePicture } from "../../projects/film-facts";
import { priceAt } from "../../protocol";
import { unitOf } from "../../protocol/providers";
import { moveTo } from "../../shell/router";
import { same, type Store, useSelect, useStore } from "../../store";
import type { Shot } from "../../story/read";
import { Button } from "../../ui";
import { type Booking, useBooking } from "../booking";
import { quoteItems } from "../locked";
import { fullName, modelNamed } from "../models/models";
import { shotName, shotTitle } from "../read";
import { outboundOf, recipeNow } from "../recipe";
import { SentFiles } from "../SentFiles";
import { providerName } from "../standing";
import { useIsSlow } from "../PriceBar";
import { planSentence } from "./plan";
import type { usePlan } from "./use-plan";
import { does } from "../../ui/is";

type OpeningProps = { booking: Booking; plan: ReturnType<typeof usePlan> };

/** The whole shoot as one sentence, one number and one press. */
export function Opening({ booking, plan }: OpeningProps) {
  const store = useStore();
  const { busy, quote } = useBooking(booking);
  const { shots, takes, isThinking, price, refused, isAsking } = plan;
  const isSlow = useIsSlow(isThinking || isAsking);
  const isTooMuch = price?.left !== undefined && price.left < price.total;
  const sentence = isThinking ? "Going through the shots" : planSentence(shots.length, takes.size);
  const shoot = () => {
    if (price) void booking.approve(price.total, `Every scene Ready, as of change ${store.cursor ?? 0}`, "The whole film, from Produce");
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
          {price && <span>to {providerName(price.provider)}</span>}
          <span>
            {!price && isSlow ? "The Mac that asks for prices isn’t answering. It may be asleep." : price?.left !== undefined && (isTooMuch ? `You have ${left(price.provider, price.left)} at ${providerName(price.provider)}, so this doesn’t fit.` : `You have ${left(price.provider, price.left)}`)}
          </span>
        </p>
      )}
      <Button look="primary" className="shoot-go" disabled={!price || isTooMuch || busy} onClick={shoot} {...does("Has the whole film shot. This is the yes to that price", { cost: price?.total ?? "unknown", unit: price && unitOf(price.provider) })}>Shoot the film</Button>
      <p className="shoot-then">ALM picks the better takes and puts the first cut together. You can close this meanwhile.</p>
      <p className="shoot-cap">That’s the most ALM may spend. If a take costs more than its price, it stops and tells you.</p>
      <Button look="quiet" onClick={() => moveTo({ open: "shots" })}>Change something first</Button>
      <section className="shoot-sent" aria-label="What goes out">
        <p>What goes out for each shot</p>
        <ul className="shoot-shots" aria-label="Every shot">
          {shots.map((shot) => <ShotCard key={shot.id} shot={shot} takes={takes.get(shot.id) ?? 1} quoteId={price ? quote?.id : undefined} />)}
        </ul>
      </section>
    </section>
  );
}

/** Whole credits are close enough, and the price next to it says what they are. Dollars say so themselves. */
const left = (provider: string, hundredths: number): string => (unitOf(provider) === "credits" ? Math.floor(hundredths / 100).toLocaleString("en-US") : priceAt(provider, hundredths));

/** The words and the files of a shot, as they were priced. Until there is a price, as they would be asked about now. */
const sentFor = (store: Store, shot: Shot, quoteId: string | undefined) =>
  (quoteId ? quoteItems(store, quoteId).find((item) => "shotId" in item && item.shotId === shot.id)?.recipe : undefined) ?? recipeNow(store, shot);

/** One shot from its card to what a model gets: the still, the very prompt, who makes it, and each file with what it is for. */
function ShotCard({ shot, takes, quoteId }: { shot: Shot; takes: number; quoteId: string | undefined }) {
  const picture = useSelect((store) => scenePicture(store, shot.data.sceneId));
  const name = useSelect((store) => shotName(store, shot));
  const title = useSelect((store) => shotTitle(store, shot));
  const { model, prompt } = useSelect((store) => sentFor(store, shot, quoteId), same);
  const files = useSelect((store) => outboundOf(store, sentFor(store, shot, quoteId), shot), same);
  const maker = modelNamed(model);
  return (
    <li aria-label={takes > 1 ? `${name}, two takes` : name}>
      <span className="shoot-still">{picture && <img src={picture} alt="" />}</span>
      <div className="shoot-facts">
        <p className="shoot-name">
          <span className="data">{name}</span> {title} {takes > 1 && <b className="data">×{takes}</b>}
        </p>
        <p>{maker ? fullName(maker) : model}</p>
      </div>
      <details className="shoot-prompt">
        {/* All of it is here. Closed, it ends after a few lines, so that the shots can be told apart at a glance. */}
        <summary>
          <span translate="no">{prompt}</span>
        </summary>
      </details>
      <SentFiles files={files} />
    </li>
  );
}
