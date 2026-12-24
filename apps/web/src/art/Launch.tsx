import "./launch.css";
import { useCallback, useState } from "react";
import { LaunchProjector } from "./LaunchProjector";

const KEY = "alm.launched";

function firstTime(): boolean {
  try {
    if (sessionStorage.getItem(KEY)) return false;
    sessionStorage.setItem(KEY, "1");
    return true;
  } catch {
    return false;
  }
}

/**
 * The reels turn, the beam sweeps on and the app is inside the light. Once per launch, under a
 * second. The app underneath takes keys and presses the whole time, and any of them ends it.
 */
export function Launch() {
  const [playing, setPlaying] = useState(firstTime);
  const end = useCallback(() => setPlaying(false), []);
  if (!playing) return null;
  return (
    <div className="launch" aria-hidden="true">
      <div className="launch-dark" />
      <div className="launch-night" />
      <div className="launch-light" />
      <div className="launch-projector">
        <LaunchProjector size="100%" onDone={end} />
      </div>
    </div>
  );
}
