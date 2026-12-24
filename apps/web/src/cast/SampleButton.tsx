import { useEffect, useRef } from "react";
import { fullOf, speaker, usePlaying } from "../media";
import type { EntityOf } from "../protocol";
import { IconButton } from "../ui";
import { Pause, Play } from "../ui/icons";

type SampleButtonProps = {
  label: string;
  sample: EntityOf<"asset"> | undefined;
  isMaking?: boolean;
  /** Makes one when there is none yet. It plays as soon as it is there. */
  onMake?: () => void;
};

/** Plays a voice. */
export function SampleButton({ label, sample, isMaking = false, onMake }: SampleButtonProps) {
  const playing = usePlaying(sample?.id ?? "");
  const isOn = playing !== null && !playing.paused;
  const source = sample && fullOf(sample.data);
  const waits = useRef(false);
  useEffect(() => {
    if (!waits.current || !sample || !source) return;
    waits.current = false;
    speaker.play(sample.id, source);
  }, [sample, source]);
  const press = () => {
    if (sample && source) speaker.toggle(sample.id, source);
    else if (!isMaking) {
      waits.current = true;
      onMake?.();
    }
  };
  return <IconButton className="voice-play" label={isMaking ? "Making it now" : isOn ? "Pause" : label} icon={isOn ? <Pause /> : <Play />} data-making={isMaking ? "" : undefined} onClick={press} />;
}
