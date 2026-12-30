import { useId } from "react";
import type { UpdateChannel } from "../protocol/settings";
import { Option } from "./bits";

const CHANNELS: readonly { id: UpdateChannel; name: string; tag?: string; about: string }[] = [
  { id: "stable", name: "Stable", tag: "Default", about: "Releases that were tested before they came out." },
  { id: "nightly", name: "Nightly", about: "The newest work on ALM, built by a machine most nights, and the betas. Nobody has tried it yet, so things may break." },
];

export const channelName = (channel: UpdateChannel): string => CHANNELS.find(({ id }) => id === channel)?.name ?? channel;

type Props = { channel: UpdateChannel; onChange: (channel: UpdateChannel) => void };

/** Which versions the app offers. The page only keeps the choice. The app reads it from the studio and looks for them. */
export function Updates({ channel, onChange }: Props) {
  const name = useId();
  return (
    <div className="pick-body">
      <p className="settings-calm">The ALM app looks for new versions by itself, and asks before it installs one. A copy from a package manager gets them from there instead.</p>
      <ul className="options" role="radiogroup" aria-label="Channel">
        {CHANNELS.map((each) => (
          <Option
            key={each.id}
            pick={{ type: "radio", group: name, checked: channel === each.id, onPick: () => onChange(each.id), says: `Has the app take ${each.name} updates` }}
            mark={null}
            title={each.name}
            tag={each.tag}
            about={each.about}
          />
        ))}
      </ul>
      <p className="settings-calm">When you go back to Stable, you keep the version you have until a newer Stable release is out. An older one might not be able to open your films.</p>
    </div>
  );
}
