import { useId } from "react";
import type { UpdateChannel } from "../protocol/settings";
import { does } from "../ui/is";
import { Group } from "./Tools";

const CHANNELS: readonly { id: UpdateChannel; name: string; mark?: string; about: string }[] = [
  { id: "stable", name: "Stable", mark: "Default", about: "Releases that were tested before they came out." },
  {
    id: "nightly",
    name: "Nightly",
    about:
      "The newest work on ALM, built by a machine most nights, and the betas. Nobody has tried it yet, so things may break. When you go back to Stable, you keep the version you have until a newer Stable release is out. An older one might not be able to open your films.",
  },
];

type Props = { channel: UpdateChannel; onChange: (channel: UpdateChannel) => void };

/** Which versions the app offers. The page only keeps the choice. The app reads it from the studio and looks for them. */
export function Updates({ channel, onChange }: Props) {
  const id = useId();
  const name = useId();
  return (
    <section className="tools" aria-labelledby={id}>
      <h2 id={id}>Updates</h2>
      <p className="settings-line">The ALM app looks for new versions by itself, and asks before it installs one. A copy from a package manager gets them from there instead.</p>
      <div className="credits">
        <Group title="Channel" isOne>
          {CHANNELS.map((each) => (
            <li key={each.id} className="tool">
              <div className="tool-about">
                <label>
                  <input type="radio" name={name} checked={channel === each.id} onChange={() => onChange(each.id)} {...does(`Has the app take ${each.name} updates`, { isFinal: true })} />
                  <strong>{each.name}</strong>
                  {each.mark && <span className="tool-mark">{each.mark}</span>}
                </label>
                <p>{each.about}</p>
              </div>
            </li>
          ))}
        </Group>
      </div>
    </section>
  );
}
