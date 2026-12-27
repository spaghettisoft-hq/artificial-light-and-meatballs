import { type FormEvent, type ReactNode, useId, useRef } from "react";
import { money } from "../protocol/credits";
import { PROVIDERS, type ProviderInfo, writtenName } from "../protocol/providers";
import type { ModelStanding, ProviderCap } from "../protocol/settings";
import { useSelect, useStore } from "../store";
import { Button } from "../ui/Button";
import { does } from "../ui/is";
import { capOf, hasKey, hundredthsIn, isWindows, monthLine } from "./connections";
import { sentTo } from "./sent";
import { type Standing, standingOf } from "./words";

/** Who gets the director's keys, their films and their money is theirs alone to say, so Splicey presses and types nothing here. */
export const only = (what: string) => does(what, { isFinal: true });

const GROUPS: readonly { title: string; category: ProviderInfo["category"] }[] = [
  { title: "Writing", category: "llm" },
  { title: "Pictures and clips", category: "media" },
  { title: "Voices", category: "voice" },
];

const STORED = { keychain: "Stored in your system keychain.", file: "Stored in a file only your account can read." };

/** Everybody in the registry, and what each needs before ALM can work with them. */
export function Providers({ models }: { models: readonly ModelStanding[] }) {
  const connections = useSelect((store) => store.providers.now);
  const id = useId();
  const { secrets, trouble } = connections;
  return (
    <section className="tools providers" aria-labelledby={id}>
      <h2 id={id}>Providers</h2>
      <p className="settings-line">Who ALM can work with. A film in your Private workspace only ever goes to a model on this computer.</p>
      {trouble ? (
        <p className="tool-problem" role="status">{trouble}</p>
      ) : (
        secrets && <p className="settings-line">API keys go in and never come back out. <span>{STORED[secrets.storage]}</span></p>
      )}
      <div className="credits">
        {GROUPS.map(({ title, category }) => (
          <Group key={category} title={title}>
            {[...PROVIDERS.values()].filter((info) => info.category === category).map((info) => (
              <Provider key={info.id} info={info} model={models.find(({ vendor }) => vendor === writtenName(info.id))} />
            ))}
          </Group>
        ))}
      </div>
    </section>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="credit" role="group" aria-labelledby={id}>
      <h4 id={id}>{title}</h4>
      <ul>{children}</ul>
    </section>
  );
}

function Provider({ info, model }: { info: ProviderInfo; model: ModelStanding | undefined }) {
  const connections = useSelect((store) => store.providers.now);
  const id = useId();
  const isConnected = hasKey(connections, info);
  const cap = capOf(connections, info.id);
  return (
    <li className="tool provider" aria-labelledby={id}>
      <div className="tool-about">
        <strong id={id}>{info.label}</strong>
        <p>{aboutOf(info)}</p>
        {!info.isLocal && <p>{sentTo(info)}</p>}
        {info.id === "claude" && isWindows() && (
          <p>
            On Windows, Claude Code needs Git Bash. Install <Out href="https://git-scm.com/downloads/win">Git for Windows</Out>, and then start Claude Code once to sign in.
          </p>
        )}
        {info.auth.helpUrl && (
          <p className="tool-terms">
            <Out href={info.auth.helpUrl}>{HELP[info.auth.kind]}</Out>
          </p>
        )}
      </div>
      <div className="tool-now provider-now">
        {info.auth.kind === "apiKey" ? (
          <>
            <p>{isConnected ? "Connected" : "Not connected"}</p>
            <Key info={info} isConnected={isConnected} />
            {info.billing === "metered" && cap && <Cap info={info} cap={cap} isConnected={isConnected} />}
          </>
        ) : (
          <Now standing={nowOf(info, model)} />
        )}
      </div>
    </li>
  );
}

export const HELP: Record<ProviderInfo["auth"]["kind"], string> = { cli: "How to sign in", apiKey: "Get an API key", inAppLogin: "Open its website", none: "Download it" };

export function aboutOf({ id, auth, billing, unit, isLocal, baseUrl, label }: ProviderInfo): string {
  if (isLocal) return `Runs on this computer at ${baseUrl ? new URL(baseUrl).host : "127.0.0.1"}, so a Private film can use it. It is free and needs no key.`;
  if (auth.kind === "cli") return "Uses your own subscription, through its app on this computer. You sign in there, and ALM never sees your account.";
  if (auth.kind === "inAppLogin") return `Uses your ${label} account and its credits. Sign in on this computer by running “${id} auth login” once. It names its price first, and you approve it.`;
  if (billing === "metered") return "Costs money with every use, up to the monthly cap you set. Each question goes out once, and only while it fits.";
  return `Names its price first${unit === "usd" ? ", in dollars" : ", in its own credits"}, and nothing is made until you approve it.`;
}

/** What the worker knows about somebody who needs no key here. */
export function nowOf({ isLocal, label, auth }: ProviderInfo, model: ModelStanding | undefined): Standing {
  const heard = standingOf(model);
  if (isLocal && (!model || model.state === "broken")) return { tone: "quiet", words: `Not running. Start ${label} and download a model there.`, isAble: false };
  if (isLocal && model?.state === "signIn") return { tone: "attention", words: `No model yet. Download one in ${label}.`, isAble: false };
  if (isLocal && model) return { ...heard, words: model.model ? `Ready, ${model.model}` : "Ready" };
  if (auth.kind === "inAppLogin" && model?.state === "ready") return { ...heard, words: "Signed in" };
  return heard;
}

export function Now({ standing: { tone, words } }: { standing: Standing }) {
  return <p className="credit-standing" data-tone={tone}>{words}</p>;
}

/** A key goes from this field to the studio and nowhere else. The field forgets it before it is sent, and nothing ever puts one back. */
export function Key({ info: { label, auth }, isConnected }: { info: ProviderInfo; isConnected: boolean }) {
  const { providers } = useStore();
  const field = useRef<HTMLInputElement>(null);
  const { slot } = auth;
  if (slot === undefined) return null;
  const connect = (event: FormEvent) => {
    event.preventDefault();
    const key = field.current?.value.trim() ?? "";
    if (field.current) field.current.value = "";
    if (key !== "") void providers.connect(slot, key);
  };
  return (
    <form className="provider-form" onSubmit={connect}>
      <input
        ref={field}
        type="password"
        aria-label={`API key for ${label}`}
        placeholder={isConnected ? "Paste a new key" : "Paste your API key"}
        autoComplete="off"
        spellCheck={false}
        {...only(`Takes the API key for ${label}`)}
      />
      <Button type="submit" aria-label={`${isConnected ? "Replace" : "Connect"} ${label}`} {...only(`${isConnected ? "Replaces the API key for" : "Connects"} ${label}`)}>
        {isConnected ? "Replace" : "Connect"}
      </Button>
      {isConnected && (
        <Button type="button" look="quiet" aria-label={`Remove the key for ${label}`} onClick={() => void providers.disconnect(slot)} {...only(`Forgets the API key for ${label}`)}>
          Remove
        </Button>
      )}
    </form>
  );
}

/** The most that may go in a month. It holds until the director changes it. */
export function Cap({ info: { id, label }, cap, isConnected }: { info: ProviderInfo; cap: ProviderCap; isConnected: boolean }) {
  const store = useStore();
  const field = useRef<HTMLInputElement>(null);
  const { capHundredths, unit } = cap;
  const set = (event: FormEvent) => {
    event.preventDefault();
    const hundredths = hundredthsIn(field.current?.value ?? "");
    if (hundredths === undefined) return store.say("Type the cap as an amount, such as 20.");
    void store.providers.setCap(id, hundredths === 0 ? null : hundredths);
  };
  const isSet = capHundredths !== null && capHundredths > 0;
  return (
    <>
      <form className="provider-form" onSubmit={set}>
        <label>
          <span>Monthly cap, {unit === "usd" ? "$" : "credits"}</span>
          <input
            // What another device set replaces what stands here.
            key={capHundredths}
            ref={field}
            type="text"
            inputMode="decimal"
            aria-label={`Monthly cap for ${label}`}
            placeholder="20.00"
            defaultValue={isSet ? (capHundredths / 100).toFixed(2) : ""}
            autoComplete="off"
            {...only(`Says how much ${label} may cost in a month`)}
          />
        </label>
        <Button type="submit" aria-label={`Set the cap for ${label}`} {...only(`Sets how much ${label} may cost in a month`)}>
          Set
        </Button>
        {isSet && (
          <Button type="button" look="quiet" aria-label={`Remove the cap for ${label}`} onClick={() => void store.providers.setCap(id, null)} {...only(`Takes the cap for ${label} away, so nothing more is spent there`)}>
            Remove
          </Button>
        )}
      </form>
      {isSet || cap.spentHundredths + cap.reservedHundredths > 0 ? (
        <p>
          {isSet && <strong className="data">{money(unit, capHundredths)}/month</strong>} {monthLine(cap)}
        </p>
      ) : (
        <p>{isConnected ? "Set a monthly cap, and it can write." : "It can write once it has a key and a monthly cap."}</p>
      )}
    </>
  );
}

export function Out({ href, children }: { href: string; children: string }) {
  return (
    <a className="link" href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}
