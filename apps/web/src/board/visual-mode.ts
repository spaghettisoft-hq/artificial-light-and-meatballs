import type { ScenePrevis } from "../protocol";

/**
 * How a scene or a shot shows what it will look like. A keyframe is a drawing or a still. A previs is the same
 * moment with its people and its camera in space, and the ALM Previs Engine brings it.
 */
export type VisualMode = ScenePrevis["mode"];

/** What draws each mode. Every place that shows a scene has the keyframe, and any other mode is one more entry. */
export type Visuals<T> = Readonly<{ keyframe: T } & Partial<Record<VisualMode, T>>>;

/** The mode that is asked for, if there is something here to draw it, and otherwise the keyframe. */
export const visualModeIn = (visuals: Visuals<unknown>, asked: VisualMode = "keyframe"): VisualMode => (visuals[asked] === undefined ? "keyframe" : asked);

export const visualFor = <T>(visuals: Visuals<T>, asked?: VisualMode): T => visuals[visualModeIn(visuals, asked)] ?? visuals.keyframe;
