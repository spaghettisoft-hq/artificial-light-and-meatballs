import { useCallback, useRef, useState } from "react";
import { useEntity, useSelect, useStore } from "../store";
import { formatLength, parseLength } from "../story/length";
import { timesOf } from "../story/read";
import { Button, Popover } from "../ui";
import { BareButton } from "../ui/Button";

const COMMON = ["0:15", "0:30", "1:00", "2:00"];

/** How long the film runs, against how long it is meant to run. */
export function RunningTime({ projectId }: { projectId: string }) {
  const store = useStore();
  const project = useEntity("project", projectId);
  const total = useSelect((each) => timesOf(each, projectId).total);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  if (!project) return null;
  const { fps, targetFrames } = project.data;
  // Half a second either way is on time.
  const over = targetFrames !== undefined && total - targetFrames > fps / 2;

  const aim = (text: string) => {
    const frames = text.trim() ? parseLength(text, fps) : 0;
    if (frames === null) return;
    store.change("Set the length to aim for", (tx) => tx.patch("project", projectId, { targetFrames: frames || null }));
    close();
  };
  const now = formatLength(total, fps);
  const goal = targetFrames === undefined ? null : formatLength(targetFrames, fps);
  return (
    <>
      <BareButton
        ref={button}
        type="button"
        className="running-time data"
        aria-label={goal ? `Runs ${now} of ${goal}. Change the length to aim for` : `Runs ${now}. Set a length to aim for`}
        data-tip={goal ? "Length to aim for" : "Set a length to aim for"}
        data-over={over ? "" : undefined}
        data-aim={goal ? "" : undefined}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <span className="running-now">{now}</span>
        {goal && (
          <span className="running-goal">
            <span className="running-of"> of </span>
            <span className="running-aim">Aim for </span>
            {goal}
          </span>
        )}
      </BareButton>
      <Popover open={open} onClose={close} anchor={button} label="Length to aim for" align="end" className="aim">
        <label>
          How long should it run?
          <input
            className="data"
            defaultValue={goal ?? ""}
            placeholder="0:30"
            inputMode="numeric"
            onKeyDown={(event) => {
              if (event.key === "Enter") aim(event.currentTarget.value);
            }}
          />
        </label>
        <div>
          {COMMON.map((each) => (
            <Button key={each} look={each === goal ? "plain" : "quiet"} className="data" onClick={() => aim(each)}>
              {each}
            </Button>
          ))}
          {goal && (
            <Button look="quiet" onClick={() => aim("")}>
              No target
            </Button>
          )}
        </div>
      </Popover>
    </>
  );
}
