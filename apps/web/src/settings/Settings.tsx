import { TALK_KEYS } from "../memo";
import { continueSetup, isUnfinished } from "../onboarding/setup";
import { useKeptScroll } from "../shell/scroll";
import { isTouch } from "../shell/touch";
import { turnSplicey, useSpliceyOn } from "../splicey/switch";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";
import { Credits } from "./Credits";
import { Tools } from "./Tools";

/** What he sets once, for every film. */
export default function Settings() {
  const store = useStore();
  const { settings } = store;
  const scroll = useKeptScroll("settings");
  const now = useSelect((store) => store.settings.now);
  const models = useSelect((store) => store.settings.models);
  const chatgpt = useSelect((store) => store.settings.chatgpt);
  const isOn = useSpliceyOn();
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
      <Credits settings={now} models={models} chatgpt={chatgpt} talkKeys={isTouch() ? [] : TALK_KEYS} onChange={(change) => settings.change(change)} splicey={{ isOn, onTurn: turnSplicey }} />
      <Tools />
    </div>
  );
}
