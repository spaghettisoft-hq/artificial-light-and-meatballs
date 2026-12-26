import { useState } from "react";
import { Beam } from "../home/Beam";
import { IdeaBox } from "../home/IdeaBox";
import { Overlay } from "./Overlay";

/** `C` from anywhere. The same idea box as Home, over whatever the director was doing. */
export function CaptureSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [lit, setLit] = useState(false);
  return (
    <Overlay open={open} onClose={onClose} label="Capture an idea" className="capture">
      <Beam lit={lit} />
      <IdeaBox onActive={setLit} onCapture={onClose} onLeave={onClose} />
    </Overlay>
  );
}
