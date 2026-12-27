import { useEffect, useId, useState } from "react";
import { TALK_KEYS } from "../memo";
import { continueSetup, isUnfinished } from "../onboarding/setup";
import { useKeptScroll } from "../shell/scroll";
import { isTouch } from "../shell/touch";
import { turnSplicey, useSpliceyOn } from "../splicey/switch";
import { useSelect, useStore } from "../store";
import { Button } from "../ui/Button";
import { does } from "../ui/is";
import { Credits } from "./Credits";
import { Providers } from "./Providers";
import { Tools } from "./Tools";
import { Updates } from "./Updates";

/** What he sets once, for every film. */
export default function Settings() {
  const store = useStore();
  const { settings, providers } = store;
  const scroll = useKeptScroll("settings");
  const now = useSelect((store) => store.settings.now);
  const models = useSelect((store) => store.settings.models);
  const allowances = useSelect((store) => store.settings.allowances);
  const connections = useSelect((store) => store.providers.now);
  const isOn = useSpliceyOn();
  useEffect(() => providers.watch(), [providers]);
  return (
    <div className="page settings" ref={scroll}>
      <h1>Settings</h1>
      <p className="settings-line">Every project from here on is made this way. One that’s already being made keeps what it started with.</p>
      {isUnfinished(now.onboarding) && (
        <p className="settings-line">
          Your first steps aren’t finished, and your film is as you left it.{" "}
          <Button look="quiet" onClick={() => continueSetup(store)}>
            Continue setup
          </Button>
        </p>
      )}
      <Credits connections={connections} settings={now} models={models} allowances={allowances} talkKeys={isTouch() ? [] : TALK_KEYS} onChange={(change) => settings.change(change)} splicey={{ isOn, onTurn: turnSplicey }} />
      <Providers models={models} />
      <Tools />
      <Updates channel={now.updateChannel} onChange={(updateChannel) => settings.change({ updateChannel })} />
      <Diagnostics />
    </div>
  );
}

/** A file about how ALM is doing, for a bug report. Only the director's own finger makes one, because it is there to be passed on. */
function Diagnostics() {
  const id = useId();
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const save = async (): Promise<void> => {
    setState("busy");
    try {
      await saveDiagnostics();
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <section className="tools" aria-labelledby={id}>
      <h2 id={id}>When something is broken</h2>
      <p className="settings-line">Diagnostics are a ZIP to attach to a bug report. It says how ALM is doing, and has none of your films, keys or names in it. Have a look inside before you share it.</p>
      <div className="tools-quick">
        <div>
          <Button disabled={state === "busy"} onClick={() => void save()} {...does("Saves a file about how ALM is doing, for the director to attach to a bug report", { isFinal: true })}>
            Export diagnostics…
          </Button>
          {state === "failed" && <p role="alert">That didn’t work. Try it again, or choose Export Diagnostics in the Help menu of the app. That one works without the studio.</p>}
        </div>
      </div>
    </section>
  );
}

async function saveDiagnostics(): Promise<void> {
  const response = await fetch("/api/diagnostics", { method: "POST", headers: { "X-ALM": "1" } });
  if (!response.ok) throw new Error(`The studio answered ${response.status}.`);
  const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
  const address = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = address;
  link.download = name ?? "alm-diagnostics.zip";
  link.click();
  // The browser reads it after this, and nothing says when it is done.
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
}
