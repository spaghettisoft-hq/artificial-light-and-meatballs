import type { Box, DataOf, Entity, EntityOf, Kind, Mix, Section } from "../protocol";

/** Names for the parts of the wire contract a film is built from. */
export type { Box, Entity, EntityOf, Mix, Section };

export type SceneData = DataOf<"scene">;
export type BeatData = DataOf<"beat">;
export type AssetData = DataOf<"asset">;
export type Aspect = DataOf<"project">["aspect"];
export type Rights = AssetData["rights"];
export type Track = Mix["tracks"][number];
export type TrackRole = Track["role"];
export type Fit = Extract<Section, { type: "clip" }>["fit"];
export type Move = NonNullable<BeatData["move"]>;

/** The kinds a film reads. It ignores the rest. */
export type FilmKind = Extract<
  Kind,
  "project" | "scene" | "beat" | "shot" | "take" | "asset" | "cut" | "character" | "job" | "brand" | "campaign"
>;
