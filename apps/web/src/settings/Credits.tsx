import "./settings.css";
import { type ReactNode, useId } from "react";
import { canonicalId, drawerName, PROVIDERS, vendorName, writtenName } from "../protocol/providers";
import type { Allowance, ModelStanding, Settings, Vendor } from "../protocol/settings";
import type { Connections } from "../store/providers";
import { does } from "../ui/is";
import { DRAWERS, hasKey, missingFor, MOST_WRITERS, standingOfApi, WRITERS } from "./connections";
import { sentTo } from "./sent";
import { COUNTS, listed, type Standing, standingOf, weekOf } from "./words";

type CreditsProps = {
  settings: Settings;
  /** Who has an API key and a cap. */
  connections: Connections;
  models: readonly ModelStanding[];
  /** How much of each subscription is used, by the provider's id. */
  allowances: Readonly<Record<string, Allowance>>;
  /** None on a device without a keyboard. */
  talkKeys: readonly { value: string; label: string }[];
  onChange: (change: Partial<Settings>) => void;
  /** On this device only, and no part of what every film gets. */
  splicey: { isOn: boolean; onTurn: (on: boolean) => void };
};

/** The settings, as the credits every film from here on will have. */
export function Credits({ settings, connections, models, allowances, talkKeys, onChange, splicey }: CreditsProps) {
  const { writers, editor, imagesBy, drawingsAtOnce, roughVoices, talkKey } = settings;
  const standing = (vendor: Vendor): Standing => {
    const heard = standingOf(models.find((each) => each.vendor === vendor));
    const info = PROVIDERS.get(canonicalId(vendor));
    if (info?.billing === "metered") return standingOfApi(info, connections, heard);
    // Nothing is ever heard of a program that doesn't run.
    if (info?.isLocal && (heard.words === "Nothing heard yet" || !models.some(({ vendor: one, state }) => one === vendor && state === "ready"))) return { tone: "quiet", words: "Not running", isAble: false };
    return heard;
  };
  // One that is chosen stays here whatever became of it, so that it can be taken out. Of the rest there are only those that
  // could write with one step more. "Providers" below has everybody, and what they need.
  const chosen = [...new Set([...writers, editor])];
  const isNear = ({ vendor, info }: (typeof WRITERS)[number]): boolean =>
    info.billing === "metered" ? hasKey(connections, info) : info.isLocal ? models.some((each) => each.vendor === vendor && each.state === "ready") : true;
  const names = [...WRITERS.filter((one) => chosen.includes(one.vendor) || isNear(one)).map(({ vendor }) => vendor), ...chosen.filter((vendor) => !WRITERS.some((one) => one.vendor === vendor))];
  const isShut = (vendor: Vendor): boolean => {
    const info = PROVIDERS.get(canonicalId(vendor));
    return info !== undefined && missingFor(info, connections) !== undefined;
  };
  const week = weekOf(allowances[imagesBy]);
  const drawer = PROVIDERS.get(imagesBy);
  const toggle = (vendor: Vendor) => {
    const next = names.filter((each) => (each === vendor ? !writers.includes(each) : writers.includes(each)));
    // Somebody has to write it.
    if (next.length > 0 && next.length <= MOST_WRITERS) onChange({ writers: next });
  };
  return (
    <div className="credits">
      <Credit role="Written by" note={writersNote(writers, standing)}>
        {names.map((vendor) => {
          const isIn = writers.includes(vendor);
          return <Name key={vendor} text={vendorName(vendor)} standing={standing(vendor)} on={isIn} isOnly={writers.length === 1 && isIn} isOff={!isIn && (writers.length >= MOST_WRITERS || isShut(vendor))} onPick={() => toggle(vendor)} says={`Says whether ${vendorName(vendor)} writes`} />;
        })}
      </Credit>
      <Credit role="Edited by" isOne note={standing(editor).isAble ? "Reads every take and makes one script from them." : `${vendorName(editor)} can’t work right now.${standing(editor).needsSignIn ? ` Sign in to ${vendorName(editor)} on the worker’s Mac.` : ""}`}>
        {names.map((vendor) => (
          <Name key={vendor} among="editor" text={vendorName(vendor)} standing={standing(vendor)} on={vendor === editor} isOff={vendor !== editor && isShut(vendor)} onPick={() => onChange({ editor: vendor })} says={`Has ${vendorName(vendor)} choose and edit`} />
        ))}
      </Credit>
      <Credit role="Drawn by" isOne note={`${drawer ? `${sentTo(drawer, drawerName(imagesBy), ["draw"])} ` : ""}The number is how many are drawn at once, for all projects together. More is faster and uses up what ${drawerName(imagesBy)} gives you sooner.${week ? ` At ${week.floor}% drawings wait, so your other agents have room.` : ""}`}>
        {DRAWERS.map(({ id }) => (
          <Name key={id} among="drawer" text={drawerName(id)} standing={standing(writtenName(id))} on={id === imagesBy} onPick={() => onChange({ imagesBy: id })} says={`Has ${drawerName(id)} draw the rough cut, and sends it the pictures that go along`} />
        ))}
        <div className="credit-drawn">
          <div className="credit-frames">
            {COUNTS.map((count, index) => (
              <label key={count} className="credit-frame" data-lit={index < drawingsAtOnce ? "" : undefined}>
                <input type="radio" name="drawings" aria-label={`${count} at a time`} checked={index + 1 === drawingsAtOnce} onChange={() => onChange({ drawingsAtOnce: index + 1 })} />
                <span aria-hidden="true">{index + 1}</span>
              </label>
            ))}
          </div>
          {week && (
            <div className="credit-week">
              <div className="week-film" style={{ "--left": `${week.left}%`, "--floor": `${week.floor}%` }} aria-hidden="true" />
              <p>
                <strong>{week.left}% of the week is left.</strong> {week.startsOver && `It starts over ${week.startsOver}.`}
              </p>
            </div>
          )}
        </div>
      </Credit>
      <Credit role="Voiced by" isOne note="For rough versions, before anybody real speaks a line.">
        <Name among="voices" text="Our own voices" standing={{ tone: "done", words: "Free", isAble: true }} on={roughVoices === "own"} onPick={() => onChange({ roughVoices: "own" })} says="Has ALM’s own voices speak rough versions" />
        <Name among="voices" text="ElevenLabs" standing={{ tone: "quiet", words: "Costs credits. It needs a cap first.", isAble: false }} on={roughVoices === "elevenlabs"} isOff />
      </Credit>
      {talkKeys.length > 0 && (
        <Credit role="On your cue" isOne note="Hold it to talk. Tap it twice and it stays on, tap once to stop.">
          {talkKeys.map(({ value, label }) => (
            <Name key={value} among="talk" text={label} on={value === talkKey} onPick={() => onChange({ talkKey: value })} />
          ))}
        </Credit>
      )}
      <Credit role="On call" note={`He comes to any page${talkKeys.length > 0 ? " when you hold that key, or" : ""} when you press him in the corner. Talk, and draw on whatever you mean. Turned off, he is off on this device only.`}>
        <Name text="Splicey" on={splicey.isOn} onPick={() => splicey.onTurn(!splicey.isOn)} />
      </Credit>
    </div>
  );
}

function writersNote(writers: readonly Vendor[], standing: (vendor: Vendor) => Standing): string {
  const named = (vendors: readonly Vendor[]) => listed(vendors.map((vendor) => vendorName(vendor)));
  const away = writers.filter((vendor) => !standing(vendor).isAble);
  const rest = writers.filter((vendor) => !away.includes(vendor));
  if (away.length > 0) {
    const signedOut = away.filter((vendor) => standing(vendor).needsSignIn);
    const missing = `${named(away)} can’t write right now${rest.length > 0 ? `, so ${named(rest)} ${rest.length > 1 ? "write" : "writes"} without it` : ", so nobody would write"}.`;
    return signedOut.length > 0 ? `${missing} Sign in to ${named(signedOut)} on the worker’s Mac.` : missing;
  }
  if (writers.length >= MOST_WRITERS) return "Each writes their take on your idea. Three is the most, so take one out to let another in.";
  return writers.length === 1 ? "Writes a take on your idea. Somebody has to, so the last one stays." : "Each writes their take on your idea.";
}

type CreditProps = { role: string; note: string; isOne?: boolean; children: ReactNode };

/** One line of the credits. `isOne` when only one of its names can be in. */
function Credit({ role, note, isOne, children }: CreditProps) {
  const id = useId();
  return (
    <section className="credit" role={isOne ? "radiogroup" : "group"} aria-labelledby={id} aria-describedby={`${id}note`}>
      <h2 id={id}>{role}</h2>
      <div className="credit-names">{children}</div>
      <p className="credit-note" id={`${id}note`}>
        {note}
      </p>
    </section>
  );
}

type NameProps = {
  /** The names of which only one can be in. Without it each goes in and out by itself. */
  among?: string;
  text: string;
  standing?: Standing;
  on: boolean;
  /** The last one in, which can’t go out. */
  isOnly?: boolean;
  isOff?: boolean;
  onPick?: () => void;
  /** What it does, for a choice that only the director makes: who gets their films. */
  says?: string;
};

/** A name in the credits, lit when it's in. A real radio button or checkbox underneath, so arrow keys and screen readers just work. */
function Name({ among, text, standing, on, isOnly, isOff, onPick, says }: NameProps) {
  const id = useId();
  return (
    <label className="credit-name" data-off={isOff ? "" : undefined}>
      <input type={among ? "radio" : "checkbox"} {...(among && { name: among })} aria-label={text} aria-describedby={standing && id} checked={on} aria-disabled={isOnly || undefined} disabled={isOff} onChange={() => onPick?.()} {...(says && does(says, { isFinal: true }))} />
      <span className="credit-word" data-lit={on ? "" : undefined}>
        {text}
      </span>
      {standing && (
        <span className="credit-standing" id={id} data-tone={standing.tone}>
          {standing.words}
        </span>
      )}
    </label>
  );
}
