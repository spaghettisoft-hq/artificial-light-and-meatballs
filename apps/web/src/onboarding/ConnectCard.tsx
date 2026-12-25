import "../settings/settings.css";
import { useEffect, useId, useState } from "react";
import type { ProviderInfo } from "../protocol/providers";
import { writtenName } from "../protocol/providers";
import { type ConnectStep, connectStepsOf, isConnected, isStepDone } from "../settings/connect";
import { capOf, hasKey } from "../settings/connections";
import { aboutOf, Cap, HELP, Key, Now, nowOf, only, Out } from "../settings/Providers";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";

type Connection = {
  isReady: boolean;
  /** They say that they are signed in. The worker only looks now and then, and the first question finds out. */
  trust: () => void;
};

/** Whether ALM can work with somebody, as far as anybody knows. */
export function useConnection(info: ProviderInfo | undefined): Connection {
  const [trusted, setTrusted] = useState<string>();
  const isSeen = useSelect((store) => info !== undefined && isConnected(info, heardOf(store, info)));
  return { isReady: info !== undefined && (isSeen || trusted === info.id), trust: () => setTrusted(info?.id) };
}

const heardOf = ({ providers, settings }: ReturnType<typeof useStore>, { id }: ProviderInfo) => ({ connections: providers.now, model: settings.models.find(({ vendor }) => vendor === writtenName(id)) });

/**
 * What it takes to connect one provider, right here. Who that is and what they need is in the registry, so a new one
 * needs nothing in this file. It is no card that an agent can write: a key, a cap and a sign-in are the director's own.
 */
export function ConnectCard({ info, connection: { isReady, trust } }: { info: ProviderInfo; connection: Connection }) {
  const store = useStore();
  const id = useId();
  const { auth, label } = info;
  // Only for a key, because the system may ask them to unlock the keychain for it.
  useEffect(() => (auth.kind === "apiKey" ? store.providers.watch() : undefined), [store, auth.kind]);
  const trouble = useSelect(({ providers }) => (auth.kind === "apiKey" ? providers.now.trouble : null));
  // A key and a cap can be changed at any time. A sign-in that worked has nothing more to say.
  const steps = connectStepsOf(info).filter(({ kind }) => !isReady || kind === "key" || kind === "cap");
  return (
    <section className="welcome-connect" aria-labelledby={id} data-ready={isReady ? "" : undefined}>
      <h2 id={id}>{isReady ? `${label} is connected` : `Connect ${label}`}</h2>
      {!isReady && <p>{aboutOf(info)}</p>}
      {trouble && <p className="welcome-problem" role="status">{trouble}</p>}
      {steps.length > 0 && (
        <ol>
          {steps.map((step) => (
            <Step key={step.kind} step={step} info={info} onTrust={trust} />
          ))}
        </ol>
      )}
      {!isReady && auth.helpUrl && (
        <p className="welcome-small">
          <Out href={auth.helpUrl}>{HELP[auth.kind]}</Out>
        </p>
      )}
    </section>
  );
}

function Step({ step, info, onTrust }: { step: ConnectStep; info: ProviderInfo; onTrust: () => void }) {
  const store = useStore();
  const connections = useSelect(({ providers }) => providers.now);
  const model = useSelect((each) => heardOf(each, info).model);
  const isDone = isStepDone(step, info, { connections, model });
  const cap = capOf(connections, info.id);
  return (
    <li data-done={isDone ? "" : undefined}>
      <span>
        {step.words}
        {isDone && <b> · Done</b>}
      </span>
      {step.kind === "key" && <Key info={info} isConnected={hasKey(connections, info)} />}
      {step.kind === "cap" && cap && <Cap info={info} cap={cap} isConnected={hasKey(connections, info)} />}
      {(step.kind === "signIn" || step.kind === "run") && !isDone && (
        <>
          <Now standing={nowOf(info, model)} />
          <div className="welcome-ways">
            {step.kind === "signIn" ? (
              <Button onClick={onTrust} {...only(`Says that the director has signed in to ${info.label}`)}>
                I’ve signed in
              </Button>
            ) : (
              <Button onClick={() => void store.settings.load()}>Look again</Button>
            )}
          </div>
        </>
      )}
    </li>
  );
}
