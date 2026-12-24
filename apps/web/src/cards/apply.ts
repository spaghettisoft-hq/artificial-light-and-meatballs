import { plainName, type ScratchVoice, speaks } from "../film";
import type { DataOf } from "../protocol";
import type { Store, Transaction } from "../store";
import { newBeat } from "../story/beats";
import { rankAt } from "../story/order";
import { type Beat, beatsOf, isLocked, type Scene, shotsOf } from "../story/read";
import { speakerLink } from "../story/speakers";
import { findVoice, VOICES } from "../cast/voices";
import { ownDrawingOf } from "../production/drawing";
import type { Changes } from "./changes";
import type { Kept } from "./note";
import { castingOf, voicesOf } from "./voices";

/** A line that was cut has no id any more to look it up by. This says where it stood. */
export const CUT = "cut:";

export type Applied = {
  changeIds: string[];
  /** Lines as they were, for `CardNote.was`. */
  was: Record<string, string>;
  /** The lines that sound different now. */
  heard: string[];
  /** What changed beyond this scene, in one sentence. */
  told?: string;
  /** Scenes he called Ready, where nothing changed. */
  kept?: Kept;
};

/** Writes what he asked for into the script, as steps he can undo. `beats` are the lines as they were numbered for the crew. */
export function apply(store: Store, scene: Scene, { beats }: Shown, changes: Changes): Applied {
  const done: Applied = { changeIds: [], was: {}, heard: [] };
  const id = store.change("Change a scene as you said", (tx) => writeScene(store, tx, scene, beats, changes, done));
  if (id) done.changeIds.push(id);
  for (const voice of changes.voices) giveVoice(store, scene, voice, done);
  return done;
}

function writeScene(store: Store, tx: Transaction, scene: Scene, beats: readonly Beat[], { lines, acts, cuts, adds, sees, picture, camera, paces }: Changes, done: Applied): void {
  const { projectId } = scene;
  if (!projectId) return;
  const open = () => {
    // He said yes to it before. Now he wants something else, and that is on record.
    if (isLocked(scene)) tx.patch("scene", scene.id, { status: "revise" });
  };
  const write = (number: number, field: "line" | "action", text: string) => {
    const beat = beats[number - 1];
    if (!beat || beat.data[field] === text) return;
    open();
    done.was[`${beat.id}:${field}`] = beat.data[field];
    if (field === "line") done.heard.push(beat.id);
    tx.patch("beat", beat.id, { [field]: text });
  };
  for (const { number, text } of lines) write(number, "line", text);
  for (const { number, text } of acts) write(number, "action", text);
  for (const { number, pace } of paces) {
    const beat = beats[number - 1];
    if (!beat || (beat.data.pace ?? 1) === pace) continue;
    open();
    done.heard.push(beat.id);
    tx.patch("beat", beat.id, { pace: pace === 1 ? null : pace });
  }

  /** Which lines take the place of each one in the shots that cover it. */
  const instead = new Map<string, string[]>(beats.map(({ id }) => [id, [id]]));
  const orders = beats.map(({ data }) => data.order);
  // From the end, so that the numbers of those before stay right.
  for (const { after, speaker, text, action } of adds.toSorted((a, b) => a.after - b.after).toReversed()) {
    open();
    const order = rankAt(orders, after);
    orders.splice(after, 0, order);
    const id = tx.create("beat", { projectId, data: newBeat(store, projectId, { sceneId: scene.id, order }, { line: text, action, ...said(store, projectId, speaker) }) });
    done.was[`${id}:line`] = "";
    done.heard.push(id);
    const beside = beats[after - 1] ?? beats[0];
    if (beside) instead.get(beside.id)?.splice(after > 0 ? 1 : 0, 0, id);
  }
  for (const number of cuts) {
    const beat = beats[number - 1];
    if (!beat) continue;
    open();
    done.was[CUT + beat.data.order] = [beat.data.speaker, beat.data.line.trim() || beat.data.action.trim()].filter(Boolean).join(": ");
    instead.set(beat.id, (instead.get(beat.id) ?? []).filter((id) => id !== beat.id));
    tx.delete(beat.id);
  }
  const shots = shotsOf(store, scene);
  for (const shot of shots) tx.patch("shot", shot.id, { beatIds: shot.data.beatIds.flatMap((id) => instead.get(id) ?? [id]) });

  const [shot] = shots;
  if (camera && shot && shot.data.camera !== camera) {
    open();
    tx.patch("shot", shot.id, { camera });
  }
  // A picture that is there is changed as he said, and his words stay with it. The first one is drawn from the script alone.
  const seen = sees.reduce((text, one) => replaced(text, one.old, one.text), scene.data.action);
  const action = seen === scene.data.action && picture && !ownDrawingOf(store, scene) ? [seen.trim(), picture].filter(Boolean).join(" ") : seen;
  if (action !== scene.data.action) {
    open();
    done.was[`${scene.id}:action`] = scene.data.action;
    tx.patch("scene", scene.id, { action });
  }
}

/** Puts other words where the old ones stand. If they aren't there, it was about something else, and nothing changes. */
function replaced(text: string, old: string, next: string): string {
  if (!old) return text.trim() ? text : next;
  const at = text.toLowerCase().indexOf(old.toLowerCase());
  return at < 0 ? text : `${text.slice(0, at)}${next}${text.slice(at + old.length)}`;
}

export function said(store: Store, projectId: string, name: string): Partial<DataOf<"beat">> {
  const { speaker, characterId } = speakerLink(store, projectId, name);
  return { ...(speaker && { speaker }), ...(characterId && { characterId }) };
}

/**
 * Somebody sounds different from now on, in this film only. A scene he said yes to keeps what he heard, except
 * for the one he says it on.
 */
function giveVoice(store: Store, { id: sceneId, projectId }: Scene, { name, voice, speed }: Changes["voices"][number], done: Applied): void {
  const project = store.get("project", projectId);
  if (!project || !projectId) return;
  const now = [...voicesOf(store, projectId)];
  const old = now.find(([who]) => plainName(who) === plainName(name));
  const chosen = VOICES.find((one) => one.name.toLowerCase() === voice.toLowerCase());
  const voiceId = chosen?.voiceId ?? old?.[1].voiceId;
  if (!old || !voiceId || (old[1].voiceId === voiceId && old[1].speed === speed)) return;
  const [who, was] = old;
  const called = findVoice({ engine: "scratch", voiceId, speed })?.name ?? voice;
  const lines = store.list("beat", projectId);
  const casting = castingOf(store, projectId);
  const saidBy = (name: string) => lines.filter((beat) => beat.data.speaker?.trim() === name);
  // Some lines can be linked to somebody in the cast, and others only have the name.
  const keysOf = (name: string) => [...new Set(saidBy(name).map((beat) => casting.keyFor(beat)))];
  const his = keysOf(who);
  // Voices that nobody chose are dealt out among those that are left. Now that one goes, the others keep theirs.
  const isDealt = (name: string) => !store.list("character").some((one) => one.data.voice?.engine === "scratch" && saidBy(name).some((beat) => speaks(beat, one)));
  const others = now.flatMap(([name, { voiceId: id, speed: own }]) => (isDealt(name) ? keysOf(name).map((key) => [key, { voiceId: id, speed: own }] as const) : []));
  const voices = { ...Object.fromEntries(others), ...project.data.voices, ...Object.fromEntries(his.map((key) => [key, { voiceId, speed }])) };
  const spoken = lines.filter((beat) => beat.data.line.trim() && his.includes(casting.keyFor(beat)));
  const isHere = isLocked(store.get("scene", sceneId)) && spoken.some(({ data }) => data.sceneId === sceneId);
  const id = store.change(`Give ${who} the voice ${called}`, (tx) => {
    tx.patch("project", projectId, { voices });
    if (isHere) tx.patch("scene", sceneId, { status: "revise" });
  });
  if (!id) return;
  done.changeIds.push(id);
  const isReady = ({ data }: Beat) => isLocked(store.get("scene", data.sceneId));
  const scenesIn = (all: readonly Beat[]) => [...new Set(all.map(({ data }) => data.sceneId))];
  done.heard.push(...spoken.filter((beat) => !isReady(beat)).map((beat) => beat.id));
  const ready = scenesIn(spoken.filter(isReady));
  const [here, kept] = [scenesIn(spoken.filter((beat) => !isReady(beat))).length, ready.length];
  // He can mean two people at once, and one press is for all of them.
  if (kept > 0) done.kept = { who: [...(done.kept?.who ?? []), ...his], sceneIds: [...new Set([...(done.kept?.sceneIds ?? []), ...ready])], changeId: id };
  const how = was.voiceId === voiceId ? `${who} speaks ${speed < was.speed ? "slower" : "faster"}` : `${who} sounds like ${called}`;
  done.told = `${done.told ? `${done.told} ` : ""}${how} in ${here === 1 ? "1 scene" : `${here} scenes`}.${kept > 0 ? ` ${kept === 1 ? "One" : kept} you called Ready ${kept === 1 ? "keeps" : "keep"} the old voice.` : ""}`;
}

/** Everything in a scene that an answer can write over, as the crew was shown it. */
export type Shown = { beats: readonly Beat[]; action: string; camera: string | undefined; voices: ReadonlyMap<string, ScratchVoice> };

export const shownNow = (store: Store, scene: Scene): Shown => ({
  beats: beatsOf(store, scene), action: scene.data.action, camera: shotsOf(store, scene)[0]?.data.camera, voices: voicesOf(store, scene.projectId ?? ""),
});

/** What answers wrote, by the same names as `fieldsOf` has. Whatever else is there he wrote himself. */
export type Ours = Map<string, string>;

/** Everything one answer writes over, by name, with what is there. */
function fieldsOf(store: Store, scene: Scene, { beats, action, camera, voices }: Shown, changes: Changes): Map<string, string> {
  const fields = new Map<string, string>();
  const add = (number: number, field: "line" | "action" | "pace") => {
    const beat = beats[number - 1];
    // Another speaker says it in other words.
    if (beat) fields.set(`${beat.id}:${field}`, field === "line" ? [beat.data.speaker ?? "", beat.data.line].join(": ") : String(beat.data[field] ?? 1));
  };
  for (const { number } of changes.lines) add(number, "line");
  for (const { number } of changes.acts) add(number, "action");
  for (const { number } of changes.paces) add(number, "pace");
  for (const number of changes.cuts) {
    const beat = beats[number - 1];
    // All of it goes, so all of it counts. A voice comes and goes by itself.
    if (beat) fields.set(`${beat.id}:`, JSON.stringify({ ...beat.data, voiceAssetId: undefined }));
  }
  if (changes.sees.length > 0 || (changes.picture && !ownDrawingOf(store, scene))) fields.set(`${scene.id}:action`, action);
  if (changes.camera) fields.set(`${scene.id}:camera`, camera ?? "");
  for (const { name } of changes.voices) {
    const [, voice] = [...voices].find(([who]) => plainName(who) === plainName(name)) ?? [];
    fields.set(`voice:${plainName(name)}`, JSON.stringify(voice ?? null));
  }
  return fields;
}

/**
 * Whether everything an answer writes over is still what the crew was shown, or what an answer before it wrote,
 * which the crew knew of. If not, he has gone on, and it was about something else.
 */
export function isAsShown(store: Store, scene: Scene, shown: Shown, changes: Changes, ours: Ours): boolean {
  const now = shownNow(store, scene);
  const isMoved = now.beats.length !== shown.beats.length || now.beats.some(({ id }, index) => id !== shown.beats[index]?.id);
  if (isMoved && changes.lines.length + changes.acts.length + changes.paces.length + changes.cuts.length + changes.adds.length > 0) return false;
  const [then, there] = [fieldsOf(store, scene, shown, changes), fieldsOf(store, scene, now, changes)];
  if ([...there].some(([name, value]) => value !== then.get(name) && value !== ours.get(name))) return false;
  // An answer before it put other words there, and these aren't among them.
  return now.action === shown.action || changes.sees.every(({ old }) => !old || now.action.toLowerCase().includes(old.toLowerCase()));
}

/** After an answer is written: everything it wrote, as it is now. */
export function remember(store: Store, scene: Scene, shown: Shown, changes: Changes, ours: Ours): void {
  // By the lines it was about. One it cut is gone, and one it added has no number yet.
  const beats = shown.beats.map((beat) => store.get("beat", beat.id) ?? beat);
  for (const [name, value] of fieldsOf(store, scene, { ...shownNow(store, scene), beats }, changes)) ours.set(name, value);
}
