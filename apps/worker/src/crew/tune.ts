import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { drawingOf, drawnFrom, freeDrawings, hasPictureInIt, isDrawable, isForDrawing, peopleShown, stillRecipe, whyHeld } from "../../../web/src/production/drawing.ts";
import { castIn as speakersIn } from "../../../web/src/cast/parts.ts";
import { isOnScreen, plainName } from "../../../web/src/film/index.ts";
import { peopleIn, takesOf } from "../../../web/src/production/read.ts";
import { type DataOf, type EntityOf, newId, type Op, ranksBetween } from "../../../web/src/protocol/index.ts";
import { same } from "../../../web/src/store/same.ts";
import { beatsOf, cardWords, shotsOf, timesOf } from "../../../web/src/story/read.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { Refused } from "../http.ts";
import { type JobContext, JobError } from "../job.ts";
import { Reading } from "../reading.ts";
import { Snapshot } from "../snapshot.ts";
import { describeBrand, describePerson, kitFor, lookOf } from "../writers/brief.ts";
import { checkPictures, describeUnseen } from "../writers/shots.ts";
import { CREW, isApproved } from "./words.ts";

type Scene = EntityOf<"scene">;
type Beat = EntityOf<"beat">;
type Shot = EntityOf<"shot">;
type Person = EntityOf<"character">;

const answer = z.object({
  title: z.string(),
  action: z.string(),
  sound: z.string(),
  camera: z.string(),
  who: z.array(z.string()),
  lines: z.array(z.object({ number: z.number(), speaker: z.string(), line: z.string(), action: z.string() })),
  redraw: z.boolean(),
  elsewhere: z.array(z.object({ what: z.enum(["look", "person"]), name: z.string() })),
  reply: z.string(),
});
type Wanted = z.infer<typeof answer>;

/** One scene with everything in it, as it was at some moment. */
type Whole = { scene: Scene; beats: readonly Beat[]; shot: Shot | undefined; shots: readonly Shot[]; people: readonly Person[]; /** Who is in each shot, by its id. */ inShot: ReadonlyMap<string, ReadonlySet<string>>; /** Whether it wants a shot, as every scene that can be drawn does. */ isPicture: boolean; /** Whether it would be drawn if it were more than a card. */ isCard: boolean };

export type Tuned = { reply: string; changeIds: string[]; places: { label: string; href: string }[] };

const ATTEMPTS = 5;
const PATIENCE_MS = 5 * 60_000;

/**
 * Changes one scene the way he asked and draws it again. The agent has no tools. It hands back the words of
 * this scene, and ALM writes them, so nothing it says can reach another scene, the look or a person.
 */
export async function tuneScene(ctx: JobContext, sceneId: string, note: string): Promise<Tuned> {
  if (!note.trim()) throw new JobError("Say what should change first.");
  const start = await turn(ctx, sceneId);
  const was = wholeOf(start, sceneId);
  ctx.progress(undefined, "Changing the scene");
  const count = was.beats.length;
  const wanted = await askFor(
    {
      model: MODELS.tune, role: page(await readRole("scene"), await readRole("kit")), prompt: promptFor(start, was, note, ctx.jobId), shape: answer,
      check: (scene) => {
        const blocked = checkPictures(start, [scene]);
        if (blocked) return blocked;
        const numbers = scene.lines.map(({ number }) => number).filter((number) => number !== 0);
        if (numbers.some((number) => !Number.isInteger(number) || number < 1 || number > count)) return `There are lines 1 to ${count}. Use 0 for a new one.`;
        return new Set(numbers).size < numbers.length ? "Each line can be there once." : undefined;
      },
    },
    { folder: ctx.folder, signal: ctx.signal, minutes: 2 },
  );

  const writes = ctx.writes.signedBy(CREW);
  const places = placesFor(start, wanted);
  // The look or a person is decided elsewhere, and another drawing would only be the same again.
  const isElsewhere = wanted.elsewhere.length > 0 && isSame(was, wanted);
  const changed = isElsewhere ? undefined : await apply(ctx, was, wanted);
  if (!changed) return { reply: isSame(was, wanted) ? wanted.reply : "You changed that yourself in the meantime, so yours stays.", changeIds: [], places };
  const trouble = changed.before === null ? undefined : await drawAgain(ctx, sceneId, note, changed.before);
  const reply = [wanted.reply, changed.isHis && "What you typed in the meantime stays.", trouble].filter(Boolean).join(" ");
  return { reply, changeIds: [writes.idFor("scene")], places };
}

const reading = (now: Snapshot): Reading => new Reading(now.all);
/** The film before the change, and the drawing that was up in the scene. */
type Before = { store: Reading; shown: ReturnType<typeof drawingOf> };
const read = (ctx: JobContext): Promise<Snapshot> => Snapshot.read(ctx.http, ctx.projectId, ctx.signal);

/** Two notes on one scene go one after the other, so the second starts from what the first one made. */
async function turn(ctx: JobContext, sceneId: string): Promise<Snapshot> {
  for (const until = performance.now() + PATIENCE_MS; ; await sleep(1_000, undefined, { signal: ctx.signal })) {
    const now = await read(ctx);
    const isBusy = notesOn(now, sceneId).some(({ id, data }) => id < ctx.jobId && ["queued", "running"].includes(data.status));
    if (!isBusy || performance.now() > until) return now;
    ctx.progress(undefined, "After your last note");
  }
}

const noteOn = z.looseObject({ ask: z.literal("scene"), sceneId: z.string() });
const notesOn = (now: Snapshot, sceneId: string): EntityOf<"job">[] =>
  now.list("job").filter(({ data }) => data.type === "crew" && noteOn.safeParse(data.input.context).data?.sceneId === sceneId).sort((a, b) => (a.id < b.id ? -1 : 1));

/** Throws when it is no longer there to change. */
function wholeOf(now: Snapshot, sceneId: string): Whole {
  const scene = now.get("scene", sceneId);
  if (!scene) throw new JobError("That scene isn't in the film any more.");
  if (isApproved(now, sceneId)) throw new JobError("That scene is approved. Set it back to Revise first.");
  const store = reading(now);
  const shots = shotsOf(store, scene);
  const [shot] = shots;
  const isCard = cardWords(store, scene) !== undefined;
  const isPicture = isDrawable(store, scene.projectId) && !isCard;
  const inShot = new Map(shots.map((one) => [one.id, new Set(peopleIn(store, one).map(({ id }) => id))]));
  return { scene, beats: beatsOf(store, scene), shot, shots, inShot, people: shot ? peopleShown(store, shot) : speakersIn(store, beatsOf(store, scene)), isPicture, isCard: isCard && isDrawable(store, scene.projectId) };
}

const said = ({ data }: Beat) => ({ speaker: data.speaker ?? "", line: data.line, action: data.action });
const SPOKEN = ["speaker", "line", "action"] as const;
const WRITTEN = ["title", "action", "sound"] as const;

/** Whether the answer is the scene as it was. */
function isSame({ scene, beats, shot, people }: Whole, wanted: Wanted): boolean {
  const isLine = (beat: Beat, index: number): boolean => {
    const line = wanted.lines[index];
    return line?.number === index + 1 && SPOKEN.every((field) => line[field].trim() === said(beat)[field].trim());
  };
  return WRITTEN.every((field) => wanted[field].trim() === scene.data[field].trim()) && wanted.camera.trim() === (shot?.data.camera ?? "").trim() && wanted.lines.length === beats.length && beats.every(isLine) && people.every(({ data }) => wanted.who.some((name) => plainName(name) === plainName(data.name)));
}

/**
 * Writes what the agent changed as one change, so one undo takes it all back, the drawing too. Where he
 * wrote something since, his words stay. `before` is what showed until then, or null when it is not drawn again.
 */
async function apply(ctx: JobContext, was: Whole, wanted: Wanted): Promise<{ isHis: boolean; before: Before | null } | undefined> {
  const writes = ctx.writes.signedBy(CREW);
  const ids = wanted.lines.map(() => newId());
  const shotId = newId();
  let isNamed = false;
  for (let attempt = 1; ; attempt++) {
    const film = await read(ctx);
    const now = wholeOf(film, was.scene.id);
    const { ops, isHis } = merge(was, now, wanted, { ids, shotId, cast: film.cast });
    const store = reading(film);
    const next = store.after(ops, film.project.id);
    const before = drawsAgain(store, next, was.scene.id, wanted.redraw) ? { store, shown: drawingOf(store, now.scene) } : null;
    const over = before?.shown?.take.id;
    const all = before === null ? ops : showNewest(next, was.scene.id, ops, now.shot);
    if (all.length === 0) return undefined;
    try {
      // Undo goes back to what a shot had. So the drawing that shows by itself gets a name first.
      if (over && now.shot && !now.shot.data.pickedTakeId && !isNamed) {
        await writes.change("drawing", "Keep the drawing", [{ op: "patch", id: now.shot.id, baseRev: now.shot.rev, patch: { pickedTakeId: over } }]);
        // Only now. When this collided, it still needs its name on the next try.
        isNamed = true;
        // He may have written something since this was read, so it is worked out again from what is there now.
        continue;
      }
      await writes.change("scene", labelFor(wanted.reply), all);
      return { isHis, before };
    } catch (error) {
      if (!(error instanceof Refused) || error.status !== 409 || attempt === ATTEMPTS) throw error;
    }
  }
}

/** The steps from the scene as it is now to the one he asked for, without a field he wrote in since `was`. */
function merge(was: Whole, now: Whole, wanted: Wanted, { ids, shotId, cast }: { ids: readonly string[]; shotId: string; cast: readonly Person[] }): { ops: Op[]; isHis: boolean } {
  const ops: Op[] = [];
  let isHis = false;
  const pick = (field: string, old: string, current: string, next: string): Record<string, string> => {
    if (next.trim() === old.trim()) return {};
    if (current === old) return { [field]: next.trim() };
    isHis ||= current.trim() !== next.trim();
    return {};
  };
  const patch = ({ id, rev }: { id: string; rev: number }, fields: Record<string, unknown>) => {
    if (Object.keys(fields).length > 0) ops.push({ op: "patch", id, baseRev: rev, patch: fields } as Op);
  };

  patch(now.scene, Object.assign({}, ...WRITTEN.map((field) => pick(field, was.scene.data[field], now.scene.data[field], wanted[field]))));

  const kept = new Map(wanted.lines.flatMap((line) => (line.number > 0 ? [[line.number, line] as const] : [])));
  const isMoved = [...kept.keys()].some((number, index, all) => index > 0 && number < (all[index - 1] ?? 0));
  const isInPlace = now.beats.map(({ id }) => id).join() === was.beats.map(({ id }) => id).join();
  const ranks = isMoved && isInPlace ? ranksBetween(null, null, wanted.lines.length) : undefined;
  const gone = new Set<string>();
  was.beats.forEach((old, index) => {
    const current = now.beats.find(({ id }) => id === old.id);
    if (!current) return;
    const line = kept.get(index + 1);
    if (!line) {
      // A gesture, a pause or a move he gave it counts as much as its words. A scratch voice comes by itself.
      const isTouched = !same({ ...current.data, voiceAssetId: undefined }, { ...old.data, voiceAssetId: undefined });
      if (isTouched) isHis = true;
      else gone.add(current.id);
      return;
    }
    const fields: Record<string, unknown> = Object.assign({}, ...SPOKEN.map((field) => pick(field, said(old)[field], said(current)[field], line[field])));
    // Whoever it was tied to doesn't say it any more.
    if ("speaker" in fields && current.data.characterId) fields.characterId = null;
    const order = ranks?.[wanted.lines.indexOf(line)];
    patch(current, { ...fields, ...(order && { order }) });
  });

  // A new line goes after the one it follows, wherever that is by now.
  const born: { id: string; after: string | undefined }[] = [];
  let last: { id: string; order: string } | undefined;
  wanted.lines.forEach((line, index) => {
    if (line.number > 0) {
      const beat = now.beats.find(({ id }) => id === was.beats[line.number - 1]?.id);
      if (beat) last = { id: beat.id, order: ranks?.[index] ?? beat.data.order };
      return;
    }
    if (!line.line.trim() && !line.action.trim()) return;
    const following = now.beats.map(({ data }) => data.order).filter((order) => !last || order > last.order).sort()[0];
    const [order = "a0"] = ranks ? [ranks[index]] : ranksBetween(last?.order ?? null, following ?? null, 1);
    const id = ids[index] ?? newId();
    const data: DataOf<"beat"> = { sceneId: now.scene.id, order: order ?? "a0", ...(line.speaker.trim() && { speaker: line.speaker.trim() }), line: line.line.trim(), action: line.action.trim(), advance: { type: "auto" }, gapFrames: 0, alternates: [] };
    ops.push({ op: "create", kind: "beat", id, projectId: now.scene.projectId, data });
    born.push({ id, after: last?.id });
    last = { id, order: data.order };
  });

  if (now.shot) {
    // A new line is in the shot of the line before it.
    const covers = new Map(now.shots.map((shot) => [shot.id, shot.data.beatIds.filter((id) => !gone.has(id))]));
    for (const { id, after } of born) ([...covers.values()].find((ids) => after !== undefined && ids.includes(after)) ?? covers.get(now.shot.id))?.push(id);
    const coversIn = ({ id, data }: Shot) => (covers.get(id)?.join() === data.beatIds.join() ? {} : { beatIds: covers.get(id) });
    const camera = pick("camera", was.shot?.data.camera ?? "", now.shot.data.camera, wanted.camera);
    for (const shot of now.shots) {
      const people = castIn(was, shot, wanted.who, cast);
      if (people === "his") isHis = true;
      patch(shot, { ...(shot === now.shot && camera), ...(people !== "his" && people), ...coversIn(shot) });
    }
    // On a card, whoever speaks over it is in no picture. Only a shot can say that.
  } else if (wanted.camera.trim() || (now.isCard && wanted.lines.some((line) => line.line.trim() && !isOnScreen(line))) || (now.isPicture && (ops.length > 0 || wanted.redraw))) {
    const beatIds = [...now.beats.map(({ id }) => id).filter((id) => !gone.has(id)), ...born.map(({ id }) => id)];
    const data: DataOf<"shot"> = { sceneId: now.scene.id, order: ranksBetween(null, null, 1)[0] ?? "a0", beatIds, title: "", camera: wanted.camera.trim(), prompt: "", characterIds: [], ...firstCast(was, wanted, cast), params: {}, frames: 96 };
    ops.push({ op: "create", kind: "shot", id: shotId, projectId: now.scene.projectId, data });
  }
  for (const beat of now.beats) if (gone.has(beat.id)) ops.push({ op: "delete", id: beat.id, baseRev: beat.rev });
  return { ops, isHis };
}

/**
 * Who comes into this shot and who leaves it. The first shot is the one that is drawn, so whoever is new
 * comes in there. Whoever leaves is in no shot any more, or the drawing would have them back. His own choice stays.
 */
function castIn(was: Whole, shot: Shot, who: readonly string[], cast: readonly Person[]): Partial<DataOf<"shot">> | "his" {
  const isNamed = (one: Person): boolean => who.some((name) => plainName(name) === plainName(one.data.name));
  const isFirst = shot.id === was.shot?.id;
  const gone = was.people.filter((one) => !isNamed(one) && (isFirst || was.inShot.get(shot.id)?.has(one.id))).map(({ id }) => id);
  const come = !isFirst ? [] : cast.filter((one) => isNamed(one) && !was.people.some(({ id }) => id === one.id)).map(({ id }) => id);
  if (gone.length + come.length === 0) return {};
  const { characterIds, leftOutIds = [] } = shot.data;
  const before = was.shots.find(({ id }) => id === shot.id)?.data;
  if (characterIds.join() !== before?.characterIds.join() || leftOutIds.join() !== (before.leftOutIds ?? []).join()) return "his";
  return { characterIds: [...characterIds.filter((id) => !gone.includes(id)), ...come], leftOutIds: [...leftOutIds.filter((id) => !come.includes(id)), ...gone] };
}

/** Who is in the first shot of a scene that had none. Whoever speaks and isn't to be seen is only heard. */
function firstCast({ people }: Whole, { who, lines }: Wanted, cast: readonly Person[]): Partial<DataOf<"shot">> {
  const isSpeaking = (one: Person): boolean => lines.some(({ speaker, line }) => line.trim() !== "" && plainName(speaker) === plainName(one.data.name));
  const isNamed = (one: Person): boolean => who.some((name) => plainName(name) === plainName(one.data.name));
  const heard = [...new Set([...people, ...cast.filter(isSpeaking)].filter((one) => !isNamed(one)).map(({ id }) => id))];
  return { characterIds: cast.filter(isNamed).map(({ id }) => id), ...(heard.length > 0 && { leftOutIds: heard }) };
}

/** Whether the scene gets another drawing. Footage, a picture of his own or a black card stays as it is. */
function drawsAgain(store: Reading, next: Reading, sceneId: string, isAsked: boolean): boolean {
  const [scene, after] = [store.get("scene", sceneId), next.get("scene", sceneId)];
  if (!scene || !after || !isDrawable(next, after.projectId) || !hasPictureInIt(next, after)) return false;
  const [shot] = shotsOf(next, after);
  if (!shot || takesOf(store, shot).some(({ data }) => data.status === "waiting" && !isForDrawing(data))) return false;
  const shown = drawingOf(store, scene);
  if (shown) return isAsked || !isSamePicture(store, next, shot);
  const hasPicture = timesOf(store, scene.projectId ?? "").opensOn.has(sceneId) || scene.data.frameAssetId || beatsOf(store, scene).some(({ data }) => data.frameAssetId);
  return !hasPicture;
}

/** Whether a drawing would be told the same. One that was old before this stays his to draw again. */
function isSamePicture(store: Reading, next: Reading, shot: Shot): boolean {
  const old = store.get("shot", shot.id);
  if (!old) return false;
  const [before, after] = [stillRecipe(store, old), stillRecipe(next, shot)];
  return before.prompt === after.prompt && before.referenceAssetIds.join() === after.referenceAssetIds.join();
}

/** The shot shows the newest drawing again, and has everybody in it, because the studio checks them there. */
function showNewest(next: Reading, sceneId: string, ops: readonly Op[], old: Shot | undefined): Op[] {
  const scene = next.get("scene", sceneId);
  const shot = scene && shotsOf(next, scene)[0];
  if (!shot) return [...ops];
  const characterIds = peopleIn(next, shot).map(({ id }) => id);
  const people = characterIds.join() === shot.data.characterIds.join() ? {} : { characterIds };
  if (!old) return ops.map((op) => (op.op === "create" && op.id === shot.id ? ({ ...op, data: { ...op.data, ...people } } as Op) : op));
  const fields = { ...people, pickedTakeId: null };
  if (ops.some((op) => op.op === "patch" && op.id === old.id)) return ops.map((op) => (op.op === "patch" && op.id === old.id ? ({ ...op, patch: { ...op.patch, ...fields } } as Op) : op));
  return [...ops, { op: "patch", id: old.id, baseRev: old.rev, patch: fields } as Op];
}

/** Asks for the drawing from the words as they are now, his newest ones too. Returns why it couldn't. */
async function drawAgain(ctx: JobContext, sceneId: string, note: string, { store: was, shown }: Before): Promise<string | undefined> {
  const store = reading(await read(ctx));
  const scene = store.get("scene", sceneId);
  const shot = scene && shotsOf(store, scene)[0];
  const [drawing] = shot && scene?.projectId ? freeDrawings(store, scene.projectId, [shot], [ctx.writes.idFor("take")]) : [];
  if (!drawing) return store && shot && whyHeld(store, shot);
  const input = shown ? drawnFrom(was, shown.shot, shown.take, note.trim(), drawing) : drawing;
  try {
    await ctx.http.signedBy(CREW).send("/api/jobs", { method: "POST", json: { id: ctx.writes.idFor("draw"), type: "draw", projectId: scene?.projectId, input }, signal: ctx.signal, confirm: ctx.confirm });
    return undefined;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    // An earlier run of this job got this far.
    return error.code === "id_reused" ? undefined : error.message;
  }
}

/** Where he can change what this scene doesn't decide. */
function placesFor(now: Snapshot, { elsewhere }: Wanted): Tuned["places"] {
  const { workspaceId } = kitFor(now);
  return elsewhere.flatMap(({ what, name }) => {
    if (what === "look") return workspaceId ? [{ label: "Open the look", href: `/products/${workspaceId}` }] : [];
    const person = now.cast.find(({ data }) => data.name.trim().toLowerCase() === name.trim().toLowerCase());
    return person ? [{ label: `Open ${person.data.name}`, href: `/cast/${person.id}` }] : [];
  }).filter(({ href }, index, all) => all.findIndex((one) => one.href === href) === index);
}

const labelFor = (reply: string): string => (reply.length > 60 ? "Changed a scene" : reply.replace(/[.!]$/, "") || "Changed a scene");

function promptFor(now: Snapshot, { scene, beats, shot, people }: Whole, note: string, jobId: string): string {
  const at = now.scenes.findIndex(({ id }) => id === scene.id);
  const outline = (one: Scene | undefined): string[] =>
    one ? [one.data.title, one.data.action, ...now.beatsOf(one.id).map(({ data }) => `${data.speaker ? `${data.speaker}: ` : ""}${data.line}${data.action ? ` (${data.action})` : ""}`)].filter(Boolean) : [];
  const earlier = notesOn(now, scene.id).filter(({ id, data }) => id < jobId && data.status === "succeeded").slice(-3);
  const lines = beats.map((beat, index) => JSON.stringify({ number: index + 1, ...said(beat) }));
  return page(
    part("The film", [now.project.data.title, now.project.data.idea ?? ""].filter(Boolean)),
    part("The brand", describeBrand(now)),
    part("The look, which this scene doesn't decide", lookOf(now)),
    part("The cast, whose looks this scene doesn't decide", now.cast.map(describePerson)),
    part("Not to be shown", describeUnseen(now)),
    part("The scene before it", outline(now.scenes[at - 1])),
    part("The scene after it", outline(now.scenes[at + 1])),
    part(`The scene, number ${at + 1} of ${now.scenes.length}`, [
      JSON.stringify({ title: scene.data.title, action: scene.data.action, sound: scene.data.sound, camera: shot?.data.camera ?? "", who: people.map(({ data }) => data.name) }),
      ...lines,
      cardWords(reading(now), scene) === undefined ? "" : "This one is words on a black card. It has no camera and no drawing.",
    ].filter(Boolean)),
    part("What they said about it before", earlier.map(({ data }) => `Director: ${String(data.input.prompt)}\nYou: ${String(data.result?.reply ?? "")}`)),
    part("What the director says is off", note),
  );
}
