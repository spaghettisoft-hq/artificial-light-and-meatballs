import { keyframeFor, masterOf, placeIn, stagedFrame, stillComing, stillNumber, stillOf } from "../../../web/src/production/chain.ts";
import { hasPicture, isOldDrawing, staleStill } from "../../../web/src/production/drawing.ts";
import { coveredBeats, type Take } from "../../../web/src/production/read.ts";
import { hasFootage } from "../../../web/src/production/standing.ts";
import type { InspectCode, InspectFinding, InspectFix } from "../../../web/src/protocol/index.ts";
import { keyframeAt, markOf, stillFrames } from "../../../web/src/story/keyframes.ts";
import { beatsOf, cardWords, type Scene, type Shot, shotsOf } from "../../../web/src/story/read.ts";
import type { Reading } from "../reading.ts";

/** A still that is there to be looked at, with what it follows. */
export type Still = { scene: Scene; shot: Shot; take: Take; assetId: string; number: number; stagingId?: string; masterId?: string };

const nameOf = (scene: Scene): string => (scene.data.title.trim() ? `“${scene.data.title.trim()}”` : "This scene");
/** "Still 2 of “Kitchen”". A still has its number from its set, which can be in several scenes. */
export const stillName = ({ scene, number }: Pick<Still, "scene" | "number">): string => `Still ${number}${scene.data.title.trim() ? ` of ${nameOf(scene)}` : ""}`;

/** Draws a still once more, after what it follows if it follows anything. */
export function againFix(now: Reading, shot: Shot, label: (number: number) => string): InspectFix {
  const isInSet = placeIn(now, shot, () => undefined, () => true) !== undefined;
  const [beatId] = shot.data.beatIds;
  return { kind: isInSet ? "rechain" : "redraw", label: label(stillNumber(now, shot)), sceneId: shot.data.sceneId, ...(beatId !== undefined && { beatId }), shotId: shot.id };
}

/** What goes together in a scene and what doesn't, from what ALM knows. Nothing is opened for it and nobody is asked. */
export function checkScene(now: Reading, scene: Scene): InspectFinding[] {
  return [...checkStaging(now, scene), ...checkStills(now, scene)];
}

const isRefilmed = (scene: Scene): boolean => scene.data.previs?.assetId !== undefined && scene.data.previs.mark === markOf(scene.data.previs.spec);

/** The shot in 3D: whether it was filmed as it is, what the solver said about it, and a frame for each line. */
function checkStaging(now: Reading, scene: Scene): InspectFinding[] {
  const { previs } = scene.data;
  if (!previs || (!previs.assetId && previs.mode === "keyframe")) return [];
  const sceneId = scene.id;
  if (!isRefilmed(scene)) {
    const words = previs.assetId ? `${nameOf(scene)} was filmed in 3D before its shot changed, so its frames in 3D are of the old one.` : `${nameOf(scene)} is shown in 3D and isn’t filmed yet.`;
    return [{ id: `oldPrevis/${sceneId}`, code: "oldPrevis", severity: "warn", message: words, sceneId, fix: { kind: "rerenderPrevis", label: previs.assetId ? "Re-render 3D" : "Render 3D", sceneId } }];
  }
  const trouble = (previs.diagnostics ?? []).map(({ kind, what, fix }, index): InspectFinding => ({
    id: `${kind}/${sceneId}/${index}`, code: kind satisfies InspectCode, severity: kind === "cameraInWall" || kind === "cameraInThing" ? "error" : "warn",
    // The shot is his to change, so there is no button that would do it for him.
    message: `${what.replace(/^./, (letter) => letter.toUpperCase())}. ${fix}`, sceneId,
  }));
  const bare = stillFrames(now, scene).filter(({ frame }) => !keyframeAt(now, scene, frame));
  const [first] = bare;
  if (!first) return trouble;
  const lines = first.beatId === undefined ? `${nameOf(scene)} has no frame in 3D for a still.` : `${bare.length === 1 ? "A line" : `${bare.length} lines`} of ${nameOf(scene)} ${bare.length === 1 ? "has" : "have"} no frame in 3D, so ${bare.length === 1 ? "its still" : "their stills"} would make up where everything is.`;
  const about = { sceneId, ...(first.beatId !== undefined && { beatId: first.beatId }) };
  return [...trouble, { id: `missingKeyframe/${sceneId}`, code: "missingKeyframe", severity: "warn", message: lines, ...about, fix: { kind: "addKeyframe", label: "Add keyframe", ...about } }];
}

/** Whether a frame that is there for want of a still is only one of the 3D clip. */
const isRough = (now: Reading, id: string | undefined): boolean => now.get("asset", id)?.data.origin === "render";

/** Every still: whether there is one, and whether what it was drawn from is still what it was. */
function checkStills(now: Reading, scene: Scene): InspectFinding[] {
  // Words on a black card are their own picture.
  if (cardWords(now, scene) !== undefined || (!scene.data.action.trim() && beatsOf(now, scene).every(({ data }) => !data.line.trim() && !data.action.trim()))) return [];
  const sceneId = scene.id;
  const shots = shotsOf(now, scene);
  const isStaged = shots.some((shot) => stagedFrame(now, shot));
  if (shots.length === 0) {
    const hasFrames = (scene.data.previs?.keyframeAssetIds?.length ?? 0) > 0;
    const way: InspectFix = hasFrames ? { kind: "rechain", label: "Draw its stills", sceneId } : { kind: "redraw", label: "Draw it", sceneId };
    const rough = [scene.data.frameAssetId, ...beatsOf(now, scene).map(({ data }) => data.frameAssetId)].find((id) => isRough(now, id));
    if (rough) return [{ id: `unstyledBeat/${sceneId}`, code: "unstyledBeat", severity: "warn", message: `${nameOf(scene)} is only a rough frame in 3D, and not drawn in the look of the film.`, sceneId, assetId: rough, fix: way }];
    if (!hasFrames && hasPicture(now, scene)) return [];
    return [{ id: `missingStill/${sceneId}`, code: "missingStill", severity: "warn", message: hasFrames ? `${nameOf(scene)} has frames in 3D and no still yet.` : `${nameOf(scene)} has no picture yet.`, sceneId, fix: way }];
  }
  return shots.flatMap((shot, index): InspectFinding[] => {
    // It is looked at once it is here.
    if (stillComing(now, shot)) return [];
    const still = stillOf(now, shot);
    const number = stillNumber(now, shot);
    const name = stillName({ scene, number });
    const [beatId] = shot.data.beatIds;
    const about = { sceneId, ...(beatId !== undefined && { beatId }), ...(still?.data.assetId && { assetId: still.data.assetId }) };
    const finding = (code: InspectCode, message: string, label?: (number: number) => string): InspectFinding[] => [{ id: `${code}/${shot.id}`, code, severity: "warn", message, ...about, ...(label && { fix: againFix(now, shot, label) }) }];
    if (!still) {
      if (hasFootage(now, shot)) return [];
      const lines = coveredBeats(now, shot);
      const frames = lines.length > 0 ? lines.map(({ data }) => data.frameAssetId ?? scene.data.frameAssetId) : [scene.data.frameAssetId];
      if (frames.some((id) => isRough(now, id))) return finding("unstyledBeat", `${name} is only the rough frame in 3D, and not drawn in the look of the film.`, (at) => `Draw Still ${at}`);
      // One drawing stands for a whole scene. In 3D each shot has a frame of its own, and wants a still from it.
      return isStaged || (index === 0 && !hasPicture(now, scene)) ? finding("missingStill", `${name} isn’t drawn yet.`, (at) => `Draw Still ${at}`) : [];
    }
    const rechain = (at: number): string => (at > 1 ? `Re-chain Still ${at}` : "Draw Still 1 again");
    switch (staleStill(now, shot, still)) {
      case "staging":
        // Filming it again comes first, and is said above.
        return isRefilmed(scene) ? finding("staleStill", `${name} was drawn before its shot in 3D changed.`, rechain) : [];
      case "master":
        return finding("staleStill", `${name} was drawn before Still 1 changed, so the room may not match.`, rechain);
      case "hero":
        return finding("staleStill", `${name} was drawn before the still it knows somebody from changed.`, rechain);
      case "loose":
        return finding("looseStill", `${name} was drawn without its frame in 3D, so the room may not match.`, rechain);
      case undefined:
        break;
    }
    if (stagedFrame(now, shot) && !keyframeFor(now, shot)) return finding("looseStill", `There is a picture in the 3D shot of ${name} that nobody has cleared, so its frame stays here and no still can be drawn from it.`);
    return isOldDrawing(now, shot, still) ? finding("staleStill", `${name} was drawn before this scene changed.`, (at) => `Draw Still ${at} again`) : [];
  });
}

/** The stills of a scene that are here, each with the frame in 3D and the first still of its set, for whoever compares them. */
export function stillsOf(now: Reading, scene: Scene): Still[] {
  return shotsOf(now, scene).flatMap((shot): Still[] => {
    const take = stillOf(now, shot);
    if (!take?.data.assetId) return [];
    const master = masterOf(now, shot)?.data.assetId;
    const staging = stagedFrame(now, shot)?.assetId;
    return [{ scene, shot, take, assetId: take.data.assetId, number: stillNumber(now, shot), ...(staging && { stagingId: staging }), ...(master && { masterId: master }) }];
  });
}

/** A picture that stands for a scene or a line without a still, such as one that the director brought. */
export type OwnFrame = { id: string; name: string; assetId: string; about: { sceneId: string; beatId?: string; assetId: string } };

/** Those of a scene: the frame of each line that no still or footage covers, and the scene's own where a line has none. */
export function framesOf(now: Reading, scene: Scene): OwnFrame[] {
  const shots = shotsOf(now, scene).filter((shot) => stillOf(now, shot) || hasFootage(now, shot));
  const covered = new Set(shots.flatMap(({ data }) => data.beatIds));
  const bare = beatsOf(now, scene).filter(({ id }) => !covered.has(id));
  const found = new Map<string, OwnFrame>();
  const add = (assetId: string | undefined, beatId?: string): void => {
    if (!assetId || found.has(assetId) || now.get("asset", assetId)?.data.media === "video") return;
    const home = scene.data.title.trim() ? nameOf(scene) : "this scene";
    const name = beatId === undefined ? `The picture of ${home}` : `The picture of a line in ${home}`;
    found.set(assetId, { id: beatId ?? scene.id, name, assetId, about: { sceneId: scene.id, ...(beatId !== undefined && { beatId }), assetId } });
  };
  for (const { id, data } of bare) add(data.frameAssetId, id);
  // A scene without a line has only its own, unless a still stands for all of it.
  const isShown = bare.some(({ data }) => !data.frameAssetId) || (beatsOf(now, scene).length === 0 && shots.length === 0);
  if (isShown) add(scene.data.frameAssetId);
  return [...found.values()];
}
