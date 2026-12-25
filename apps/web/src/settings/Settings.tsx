import { TALK_KEYS } from "../memo";
import { useKeptScroll } from "../shell/scroll";
import { isTouch } from "../shell/touch";
import { turnSplicey, useSpliceyOn } from "../splicey/switch";
import { useSelect, useStore } from "../store";
import { Credits } from "./Credits";
import { Tools } from "./Tools";

/** What he sets once, for every film. */
export default function Settings() {
  const { settings } = useStore();
  const scroll = useKeptScroll("settings");
  const now = useSelect((store) => store.settings.now);
  const models = useSelect((store) => store.settings.models);
  const chatgpt = useSelect((store) => store.settings.chatgpt);
  const isOn = useSpliceyOn();
  return (
    <div className="page settings" ref={scroll}>
      <h1>Settings</h1>
      <p className="settings-line">Every project from here on is made this way. One that’s already being made keeps what it started with.</p>
      <Credits settings={now} models={models} chatgpt={chatgpt} talkKeys={isTouch() ? [] : TALK_KEYS} onChange={(change) => settings.change(change)} splicey={{ isOn, onTurn: turnSplicey }} />
      <Tools />
    </div>
  );
}
