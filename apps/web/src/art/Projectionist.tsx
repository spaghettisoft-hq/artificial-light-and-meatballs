import "./art.css";
import "./projectionist.css";
import meat from "./projectionist-meat.webp";
import { projectionistRig, VIEW_BOX } from "./projectionist-rig";
import type { ArtProps } from "./parts";

/**
 * idle        nothing to do yet
 * looking     somebody is choosing or changing something, and he watches the screen
 * threading   something comes down from the internet
 * projecting  the film plays, and his light is on
 * waiting     something has to happen first
 * done        he takes a bow
 */
export type ProjectionistState = "idle" | "looking" | "threading" | "projecting" | "waiting" | "done";

const RIG = { __html: projectionistRig(meat) };

/**
 * The studio's mascot, at work beside the film. What he does is only for the eye: whatever it stands for is said in
 * words somewhere else. His light goes to the right without end, so his box has to end where the screen begins. It
 * never lies on the film.
 */
export function Projectionist({ state, size = 260, className = "" }: Pick<ArtProps, "size" | "className"> & { state: ProjectionistState }) {
  return <svg className={`alm-art projectionist ${className}`} viewBox={VIEW_BOX} width={size} data-state={state} aria-hidden="true" focusable="false" dangerouslySetInnerHTML={RIG} />;
}
