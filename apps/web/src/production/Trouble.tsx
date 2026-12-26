import { does } from "../ui/is";
import { useState } from "react";
import { priceAt } from "../protocol";
import { unitOf } from "../protocol/providers";
import { RequestError, useStore } from "../store";
import { Button } from "../ui";
import type { Job } from "./read";
import { providerName } from "./standing";

/** Something is wrong, in one sentence, with the one thing to do about it beside it. */
/** `spends` says what a press buys, when it does. */
export function Trouble({ words, action, onAct, spends, tone = "quiet" }: { words: string; action?: string; onAct?: () => void; spends?: string | undefined; tone?: "quiet" | "attention" }) {
  return (
    <div className="trouble" data-tone={tone} role="status">
      <p>{words}</p>
      {action && onAct && <Button onClick={onAct} {...(spends && does(spends, { cost: "unknown" }))}>{action}</Button>}
    </div>
  );
}

export function FailedTake({ why, onWords, onAgain }: { why: string; onWords: () => void; onAgain: () => void }) {
  const isAboutWords = /change the prompt/i.test(why);
  return <Trouble words={why} action={isAboutWords ? "Change the prompt" : "Try again"} onAct={isAboutWords ? onWords : onAgain} spends={isAboutWords ? undefined : "Sends the shot to be made again. It costs credits"} />;
}

type BlockedTakeProps = { provider: string; charged: number | undefined; why: string; /** Who else could make it. */ alternate: string | undefined; onWords: () => void; onAlternate: () => void };

/** A provider's filter said no. The same again would only hear it again, so the ways on are other words, or somebody else at a price of their own. */
export function BlockedTake({ provider, charged, why, alternate, onWords, onAlternate }: BlockedTakeProps) {
  return (
    <div className="trouble" role="status" aria-label="Turned down by a filter">
      <p data-tip={why}>
        Blocked by {providerName(provider)} safety filter{charged !== undefined && ` (${priceAt(provider, charged)} charged)`}.
      </p>
      <span className="trouble-choices">
        {alternate && <Button onClick={onAlternate} {...does("Asks for a new price and shows it. Nothing is bought until the director approves that")}>Re-quote on {alternate}</Button>}
        <Button look="quiet" onClick={onWords}>Change the prompt</Button>
      </span>
    </div>
  );
}

/** Nobody can say whether this one was charged. The provider's own history can, and only he may say so here. */
export function UnknownTake({ job }: { job: Job }) {
  const store = useStore();
  const [refused, setRefused] = useState<string>();
  const { paid, error } = job.data;
  const [charged, setCharged] = useState(() => String((paid?.quoteCenticredits ?? 0) / 100));
  if (!paid) return null;
  const isAmount = charged !== "" && Number(charged) >= 0;
  const settle = async (centicredits: number) => {
    try {
      store.take(await store.api.settleJob(job.id, centicredits));
    } catch (problem) {
      setRefused(problem instanceof RequestError ? problem.message : "The studio can't be reached. Try again in a moment.");
    }
  };
  const held = priceAt(paid.provider, paid.quoteCenticredits);
  return (
    <div className="trouble" data-tone="attention" role="status">
      <p>
        {error} {held} stay set aside until you say. Look in {providerName(paid.provider)}’s history: what did it charge?
      </p>
      <form
        className="trouble-choices"
        onSubmit={(event) => {
          event.preventDefault();
          void settle(Math.round(Number(charged) * 100));
        }}
      >
        <input type="number" className="data" aria-label={`${unitOf(paid.provider) === "usd" ? "Dollars" : "Credits"} it charged`} min={0} step={0.01} value={charged} onChange={(event) => setCharged(event.target.value)} />
        <Button type="submit" disabled={!isAmount} {...does("Settles what the provider charged, which only the director can look up", { isFinal: true })}>It charged that</Button>
        <Button onClick={() => void settle(0)} {...does("Says that the provider never charged, which only the director can look up", { isFinal: true })}>It never charged</Button>
      </form>
      {refused && <p>{refused}</p>}
    </div>
  );
}
