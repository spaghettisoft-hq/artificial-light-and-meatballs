import { createContext, type ReactNode, use, useEffect, useId, useRef } from "react";
import type { ProviderInfo } from "../protocol/providers";
import { useStore } from "../store";
import { Button } from "../ui/Button";
import { Check } from "../ui/icons";
import type { Now } from "./catalog";
import { connectStepsOf, isStepDone } from "./connect";
import { capOf, hasKey, isWindows } from "./connections";
import { Mark } from "./Mark";
import { aboutOf, Cap, HELP, Key, only, Out } from "./Providers";
import { sentTo, type Work } from "./sent";
import { modelOf, nameOf, type State, stateOf } from "./who";

/** Everything the page goes by, read once at its top. */
export const NowContext = createContext<Now | null>(null);

export function useNow(): Now {
  const now = use(NowContext);
  if (!now) throw new Error("useNow needs the Settings page above it.");
  return now;
}

/** A state is always a word. The dot repeats it. */
export function Status({ state: { tone, words } }: { state: Pick<State, "tone" | "words"> }) {
  return (
    <span className="settings-status" data-tone={tone}>
      {words}
    </span>
  );
}

/** What leaves this computer, in plain sight. `works` is what they are chosen for here. */
export function Sent({ info, works }: { info: ProviderInfo; works?: readonly Work[] }) {
  return <p className="settings-sent">{sentTo(info, nameOf(info.id), works)}</p>;
}

type SwitchProps = { label: string; isOn: boolean; onTurn: (on: boolean) => void; says?: string };

/** On or off, with the word beside it. A real checkbox that says it is a switch. */
export function Switch({ label, isOn, onTurn, says }: SwitchProps) {
  return (
    <label className="settings-switch" data-on={isOn ? "" : undefined}>
      <span aria-hidden="true">{isOn ? "On" : "Off"}</span>
      <input type="checkbox" role="switch" aria-label={label} checked={isOn} onChange={() => onTurn(!isOn)} {...(says && only(says))} />
      <span className="settings-track" aria-hidden="true" />
    </label>
  );
}

type OptionProps = {
  /** A radio or checkbox when it can be picked. Without one, the row only says how it is. */
  pick?: { type: "radio" | "checkbox"; group: string; checked: boolean; disabled?: boolean; onPick: () => void; says?: string | undefined; isFirst?: boolean } | undefined;
  mark: ReactNode;
  title: string;
  tag?: string | undefined;
  about?: ReactNode;
  /** What it is sent, for one online. */
  sent?: ReactNode;
  right?: ReactNode;
  isDim?: boolean;
  children?: ReactNode;
};

/** One of a few. The whole row is the label of its input, so a press anywhere on it picks it. */
export function Option({ pick, mark, title, tag, about, sent, right, isDim, children }: OptionProps) {
  const id = useId();
  const words = (
    <>
      <span className="option-mark">{mark}</span>
      <span className="option-words">
        <strong>
          {title}
          {tag && <em className="settings-tag">{tag}</em>}
        </strong>
        {about && <span id={`${id}about`}>{about}</span>}
      </span>
    </>
  );
  return (
    <li className="option" data-on={pick?.checked ? "" : undefined} data-dim={isDim ? "" : undefined}>
      <div className="option-row">
        {pick ? (
          <label className="option-main">
            <input
              type={pick.type}
              name={pick.group}
              checked={pick.checked}
              disabled={pick.disabled}
              aria-label={title}
              aria-describedby={about ? `${id}about` : undefined}
              onChange={pick.onPick}
              {...((pick.checked || pick.isFirst) && { "data-autofocus": "" })}
              {...(pick.says && only(pick.says))}
            />
            <span className="option-pick" data-many={pick.type === "checkbox" ? "" : undefined} aria-hidden="true">
              <Check />
            </span>
            {words}
          </label>
        ) : (
          <div className="option-main">{words}</div>
        )}
        {right && <div className="option-right">{right}</div>}
      </div>
      {sent}
      {children}
    </li>
  );
}

type ConnectProps = { info: ProviderInfo; /** Once they can work. Only for a picker that then gives them the job. */ onReady?: () => void };

/** What it takes to connect one account, right where it is needed. The registry says what that is. */
export function Connect({ info, onReady }: ConnectProps) {
  const store = useStore();
  const now = useNow();
  const { connections } = now.heard;
  const state = stateOf(info, now.heard);
  const model = modelOf(now.heard, info.id);
  const steps = connectStepsOf(info);
  const was = useRef(state.isAble);
  useEffect(() => {
    if (state.isAble && !was.current) onReady?.();
    was.current = state.isAble;
  }, [state.isAble, onReady]);
  const hasAKey = steps.some(({ kind }) => kind === "key");
  return (
    <div className="connect">
      {info.auth.kind !== "apiKey" && <p>{aboutOf(info)}</p>}
      {info.id === "claude" && isWindows() && (
        <p>
          On Windows, Claude Code needs Git Bash. Install <Out href="https://git-scm.com/downloads/win">Git for Windows</Out>, and then start Claude Code once to sign in.
        </p>
      )}
      <ol>
        {steps.map((step, index) => {
          const isDone = isStepDone(step, info, { connections, model });
          return (
            <li key={step.kind} className="connect-step" data-done={isDone ? "" : undefined}>
              <span className="connect-n" aria-hidden="true">
                {isDone ? <Check /> : index + 1}
              </span>
              <div>
                <strong>
                  {step.words}
                  {isDone && <span className="sr-only">, done</span>}
                </strong>
                {step.kind === "key" && <Key info={info} isConnected={hasKey(connections, info)} />}
                {step.kind === "cap" && <CapOf info={info} />}
                {(step.kind === "signIn" || step.kind === "run") && !isDone && (
                  <div className="connect-line">
                    <span>ALM sees it by itself once it is done.</span>
                    <Button look="quiet" onClick={() => void store.settings.load()}>
                      Look again
                    </Button>
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {hasAKey && connections.secrets && <p className="settings-calm">API keys go in and never come back out. {connections.secrets.storage === "keychain" ? "Stored in your system keychain." : "Stored in a file only your account can read."}</p>}
      {hasAKey && connections.trouble && (
        <p className="settings-trouble" role="status">
          {connections.trouble}
        </p>
      )}
      {info.auth.helpUrl && (
        <p className="settings-calm">
          <Out href={info.auth.helpUrl}>{HELP[info.auth.kind]}</Out>
        </p>
      )}
    </div>
  );
}

function CapOf({ info }: { info: ProviderInfo }) {
  const { connections } = useNow().heard;
  const cap = capOf(connections, info.id);
  return cap ? <Cap info={info} cap={cap} isConnected={hasKey(connections, info)} /> : null;
}

/** A mark for an account, dimmed while it can't work. */
export const AccountMark = ({ info, size, state }: { info: ProviderInfo; size?: number; state?: State }) => <Mark id={info.id} name={nameOf(info.id)} size={size ?? 22} isDim={state ? !state.isAble : false} />;
