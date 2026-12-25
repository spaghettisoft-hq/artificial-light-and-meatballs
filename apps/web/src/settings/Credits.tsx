import "./settings.css";
import { type ReactNode, useId } from "react";
import { type Allowance, type ModelStanding, type Settings, type Vendor, VENDORS } from "../protocol/settings";
import { vendorName } from "../protocol/providers";
import { COUNTS, listed, type Standing, standingOf, weekOf } from "./words";

type CreditsProps = {
  settings: Settings;
  models: readonly ModelStanding[];
  chatgpt: Allowance | null;
  /** None on a device without a keyboard. */
  talkKeys: readonly { value: string; label: string }[];
  onChange: (change: Partial<Settings>) => void;
  /** On this device only, and no part of what every film gets. */
  splicey: { isOn: boolean; onTurn: (on: boolean) => void };
};

/** The settings, as the credits every film from here on will have. */
export function Credits({ settings, models, chatgpt, talkKeys, onChange, splicey }: CreditsProps) {
  const { writers, editor, drawingsAtOnce, roughVoices, talkKey } = settings;
  const standing = (vendor: Vendor) => standingOf(models.find((each) => each.vendor === vendor));
  const week = weekOf(chatgpt);
  const toggle = (vendor: Vendor) => {
    const others = writers.filter((each) => !VENDORS.some((one) => one === each));
    const next = [...VENDORS.filter((each) => (each === vendor ? !writers.includes(each) : writers.includes(each))), ...others];
    // Somebody has to write it.
    if (next.length > 0) onChange({ writers: next });
  };
  return (
    <div className="credits">
      <Credit role="Written by" note={writersNote(writers, standing)}>
        {VENDORS.map((vendor) => (
          <Name key={vendor} text={vendorName(vendor)} standing={standing(vendor)} on={writers.includes(vendor)} isOnly={writers.length === 1 && writers.includes(vendor)} onPick={() => toggle(vendor)} />
        ))}
      </Credit>
      <Credit role="Edited by" isOne note={standing(editor).isAble ? "Reads every take and makes one script from them." : `${vendorName(editor)} can’t work right now.${standing(editor).needsSignIn ? ` Sign in to ${vendorName(editor)} on the worker’s Mac.` : ""}`}>
        {VENDORS.map((vendor) => (
          <Name key={vendor} among="editor" text={vendorName(vendor)} standing={standing(vendor)} on={vendor === editor} onPick={() => onChange({ editor: vendor })} />
        ))}
      </Credit>
      <Credit role="Drawn by" isOne note={`This many at once, for all projects together. More is faster and uses up the ChatGPT week sooner.${week ? ` At ${week.floor}% drawings wait, so your other agents have room.` : ""}`}>
        <p className="credit-word" data-lit="">
          ChatGPT, {COUNTS[drawingsAtOnce - 1]?.toLowerCase()} at a time
        </p>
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
        <Name among="voices" text="Our own voices" standing={{ tone: "done", words: "Free", isAble: true }} on={roughVoices === "own"} onPick={() => onChange({ roughVoices: "own" })} />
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
};

/** A name in the credits, lit when it's in. A real radio button or checkbox underneath, so arrow keys and screen readers just work. */
function Name({ among, text, standing, on, isOnly, isOff, onPick }: NameProps) {
  const id = useId();
  return (
    <label className="credit-name" data-off={isOff ? "" : undefined}>
      <input type={among ? "radio" : "checkbox"} {...(among && { name: among })} aria-label={text} aria-describedby={standing && id} checked={on} aria-disabled={isOnly || undefined} disabled={isOff} onChange={() => onPick?.()} />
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
