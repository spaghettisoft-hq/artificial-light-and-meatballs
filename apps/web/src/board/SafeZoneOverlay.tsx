import "./safe-zone.css";
import type { ReactNode } from "react";
import { Button } from "../ui";
import { COVERED, toggleGuide, useGuide, useTallShare } from "./safe-zone";

const percent = (share: number): string => `${(share * 100).toFixed(2)}%`;
const SAYS = "9:16 safe zone. What is beside the dashed frame is cropped on a phone, and an app covers the top, the right side and the bottom of it.";
const SAYS_TALL = "9:16 safe zone. An app covers the top, the right side and the bottom of the picture.";

/**
 * What is left of a picture on a phone, and what an app puts over it. It only lies there: every press goes through
 * it to the picture or to the two frames of a camera move, and nothing of it is in the film.
 */
export function SafeZoneOverlay({ share }: { share: number }) {
  const isCropped = share < 1;
  const side = percent((1 - share) / 2);
  return (
    <div className="safe-zone" role="img" aria-label={isCropped ? SAYS : SAYS_TALL} style={{ pointerEvents: "none" }}>
      {isCropped && <span className="safe-zone-mask" style={{ left: 0, width: side }} />}
      {isCropped && <span className="safe-zone-mask" style={{ right: 0, width: side }} />}
      <div className="safe-zone-crop" style={{ left: side, right: side }}>
        <span data-covered="top" style={{ height: percent(COVERED.top) }}><b>Title bar</b></span>
        <span data-covered="right" style={{ top: percent(COVERED.top), bottom: percent(COVERED.bottom), width: percent(COVERED.right) }}><b>Buttons</b></span>
        <span data-covered="bottom" style={{ height: percent(COVERED.bottom) }}><b>Caption</b></span>
      </div>
    </div>
  );
}

/** Turns it on and off, in Rough Cut. */
export function SafeZoneButton({ projectId }: { projectId: string }) {
  const share = useTallShare(projectId);
  return share !== undefined && <SafeZoneToggle>9:16</SafeZoneToggle>;
}

/** Turns it on and off. On in one room, it is on in the others too. */
export function SafeZoneToggle({ children }: { children: ReactNode }) {
  const isOn = useGuide();
  return (
    <Button look="quiet" className="safe-zone-button" aria-label="9:16 safe zone" aria-pressed={isOn} data-tip={isOn ? "Hide the 9:16 safe zone" : "Show the 9:16 safe zone"} onClick={toggleGuide}>
      {children}
    </Button>
  );
}
