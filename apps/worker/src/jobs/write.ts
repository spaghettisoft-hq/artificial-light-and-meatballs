import * as z from "zod/mini";
import { plainName } from "../../../web/src/film/index.ts";
import { settingsIn, settingsResponse } from "../../../web/src/protocol/settings.ts";
import { type DataOf, type EntityOf, type HistoryEntry, type Kind, type Op, ranksBetween } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS, withStandIns, writerAt } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { AgentError } from "../agents/types.ts";
import { drawNext, drawPlaces, type Going, settings } from "../chain.ts";
import { Refused } from "../http.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { type Library, patchOf } from "../library.ts";
import { fromVendor, signed, type Vendor } from "../providers/legacy.ts";
import { heldTo } from "../providers/local.ts";
import { isFreeDrawingProvider, isMetered, toolName } from "../providers/registry.ts";
import { Snapshot } from "../snapshot.ts";
import { briefFor, describePitch, kitFor, lookOf } from "../writers/brief.ts";
import { checkSwearing } from "../writers/swearing.ts";
import { WRITERS } from "../writers/cast.ts";
import { breakdown, breakdownPrompt, castOf, checkRows, describeRow, rowsOf, scenesFrom } from "../writers/breakdown.ts";
import { Card } from "../writers/card.ts";
import { withClosing } from "../writers/closing.ts";
import { checkCut, cut, cutPrompt, CutReader, LOOKS_ELSEWHERE, scenesOfCut, scenesSoFar } from "../writers/cut.ts";
import { firstWho, makeScript } from "../writers/editor.ts";
import { ADDED, checkMore, more, morePrompt, standIns } from "../writers/more.ts";
import { draftPeople, type Told, toldIn } from "../writers/people.ts";
import { describeWays } from "../writers/ways.ts";
import { firstShot, type Pictures, pictures, type WrittenScene } from "../writers/script.ts";
import { beatsIn, called, checkPictures, describeUnseen, firstShots, knownIn, lookCheck, newPeople, newPlaces, newSeating, type NewScene } from "../writers/shots.ts";
import type { Writes } from "../writes.ts";

type Line = DataOf<"pitch">["lines"][number];

const script = z.object({
  ...pictures,
  scenes: z
    .array(
      z.object({
        title: z.string(),
        action: z.string(),
        sound: z.string(),
        ...firstShot,
        beats: z.array(z.object({ kept: z.string(), speaker: z.string(), line: z.string(), action: z.string(), pause: z.number(), seconds: z.number() })).check(z.minLength(1)),
      }),
    )
    .check(z.minLength(1)),
});
const firstWords = z.object({ title: z.string(), idea: z.string() });
/** He would have to edit during every one of these for it to give up. */
const ATTEMPTS = 4;

type Script = z.infer<typeof script>;

const run = z.optional(z.string());
/** Every way to ask has these. */
const going = { run, settings };
const fromPitch = z.object({ pitchId: z.string(), keptLineIds: z.array(z.string()), ...going });
const fromDrafts = z.object({ from: z.literal("drafts"), round: z.number(), ...going });
const fromHisWords = z.object({ from: z.enum(["idea", "script"]), ...going });
/** Two scenes after the ones that are there, by the one the director chose. Another number is no job at all, and neither is one without a writer. */
const fromFilm = z.object({ from: z.literal("film"), add: z.literal(ADDED), writer: z.string(), ...going });
const input = z.union([fromPitch, fromDrafts, fromHisWords, fromFilm]);
const result = z.object({
  sceneIds: z.array(z.string()), shotIds: z.array(z.string()), replaced: z.number(),
  /** The script made from the drafts, and the vendor of its editor. */
  pitchId: z.optional(z.string()), wroteBy: z.optional(z.string()),
});
type Input = z.infer<typeof input>;
type Result = z.infer<typeof result>;

/** What goes into the film, whoever wrote it. */
type Draft = Pictures & {
  label: string; title: string; scenes: readonly WrittenScene[]; cast: readonly EntityOf<"character">[]; picked?: EntityOf<"pitch">; credits?: Pick<Result, "pitchId" | "wroteBy">;
  /** They go on with the film, and nothing that is in it changes. `isLent` is for a writer who can't draw: the first scene lends them its picture. */
  goesOn?: { isLent: boolean };
};

/** Drafts, a pitch he picked or a script of his own become scenes with a first shot each, in one change. Or the film gets two more. */
export const write = defineJob({
  type: "write",
  slots: 2,
  input,
  result,
  async run(ctx, asked) {
    const now = await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
    const made = (await landedBefore(ctx)) ?? (await writeNew(ctx, now, asked));
    // As many at a time as he set. Each starts the next one when it is done. The second waits for whoever is on the first.
    if (asked.run && made.sceneIds.length > 0 && maySendOn(asked)) {
      // Whoever goes on with a film leaves its other scenes alone, also one that has no picture yet.
      const going: Going = { run: asked.run, settings: asked.settings, ...(isMore(asked) && { sceneIds: made.sceneIds }) };
      for (let lane = 0; lane < settingsIn(asked).drawingsAtOnce; lane++) await drawNext(ctx, going);
      await drawPlaces(ctx, going);
    }
    return made;
  },
});

type More = z.infer<typeof fromFilm>;
const isMore = (asked: Input): asked is More => "from" in asked && asked.from === "film";

/** Whether the drawings may start by themselves. Going on with a film, the director was told who gets its words, and only that one draws. */
const maySendOn = (asked: Input): boolean => !isMore(asked) || drawsToo(asked);
const drawsToo = (asked: More): boolean => isFreeDrawingProvider(fromVendor(asked.writer) ?? "") && fromVendor(asked.writer) === settingsIn(asked).imagesBy;

/**
 * Who goes on with the film: the one the job names, whom the director was told about, or nobody. Settings can have
 * changed while it waited, on this device or another one, and then a film never goes to whoever is there now.
 */
async function chosenFor({ http, signal }: JobContext, asked: More): Promise<string> {
  const { settings: now } = await http.json(settingsResponse, "/api/settings", { signal });
  const who = fromVendor(asked.writer);
  const held = heldTo();
  const isIn = (names: readonly Vendor[]): boolean => who !== undefined && names.some((name) => fromVendor(name) === who);
  // In a film that stays here ALM took one of the writers on this machine, who may not be the editor of the others.
  const today = held ? [now.editor, ...now.writers] : [now.editor];
  const isStill = isIn([settingsIn(asked).editor]) && isIn(today) && (!held || held.provider === who);
  if (!who || !isStill) throw new JobError(`${toolName(who ?? asked.writer)} isn't who writes in Settings any more, so nothing was sent to anybody. Choose who writes, and ask again.`);
  return who;
}

async function writeNew(ctx: JobContext, now: Snapshot, asked: Input): Promise<Result> {
  const draft = await draftFor(ctx, now, asked).catch((error: unknown) => {
    throw error instanceof AgentError ? new JobError(error.message, { cause: error }) : error;
  });
  return land(ctx, now, draft, asked);
}

async function draftFor(ctx: JobContext, now: Snapshot, asked: Input): Promise<Draft> {
  if ("pitchId" in asked) return writeUp(ctx, now, asked);
  if (isMore(asked)) return goOn(ctx, now, asked);
  if (asked.from !== "drafts") return breakDown(ctx, now, asked);
  return cutUp(ctx, now, asked);
}

/** The run whose new people get a page while their scenes are made. A talk shows its headings, and without a run nobody would sketch anybody. */
const findsPeople = (now: Snapshot, { run, settings: set }: Input): Going | undefined => (run !== undefined && now.project.data.type !== "presentation" ? { run, settings: set } : undefined);

function newcomers(ctx: JobContext, now: Snapshot, script: Told, going: Going | undefined): Promise<EntityOf<"character">[]> {
  const found = going ? draftPeople(ctx, now, script, going) : Promise.resolve([]);
  // When the scenes fail first, nobody waits for this one any more.
  found.catch(() => undefined);
  return found;
}

/** One script from all the drafts, and then its scenes, word for word. The second step only says where they are and how we see them. */
async function cutUp(ctx: JobContext, now: Snapshot, asked: z.infer<typeof fromDrafts>): Promise<Draft> {
  const { folder, signal, progress } = ctx;
  progress(0.1, "Making one script from the drafts");
  const made = await makeScript(ctx, now, asked.round, settingsIn(asked).editor);
  progress(0.6, "Cutting it into scenes");
  const going = findsPeople(now, asked);
  const isCast = going !== undefined;
  const role = page(await readRole("cut"), await rolesOfPictures(!isCast), await readRole("kit"));
  const checkLooks = lookCheck(now, isCast);
  const idFor = (step: string): string => ctx.writes.idFor(step);
  const others = describeWays(ctx, now, made);
  const casting = newcomers(ctx, now, toldIn(made), going);
  const cuts = new CutReader(made);
  const card = new Card(ctx, made.id, (raw) => cuts.read(raw));
  const cutting = firstWho(withStandIns(MODELS.script, "json"), (model) =>
    askFor(
      {
        model, role, shape: cut, prompt: cutPrompt(now, made, isCast), onPart: (raw) => card.show(raw),
        check: (one) => {
          const wrong = [checkCut(now, one, made), checkPictures(now, one.scenes), checkLooks(scenesOfCut(now, one, made, idFor), one)].filter(Boolean).join("; ") || undefined;
          if (wrong) {
            cuts.goOver(one);
            card.show({ scenes: [] });
          }
          return wrong;
        },
      },
      { folder, signal, minutes: 5 },
    ));
  // Watching it is a courtesy, so the scenes never wait for it and nothing breaks with it.
  const shown = cutting.then(({ said }) => card.finish({ scenes: scenesSoFar(said, made, true) })).catch(() => undefined);
  const pictures = await others.after(cutting);
  const { said } = await cutting;
  await shown;
  const fresh = await casting;
  const { looks, places, filmLook } = said;
  return { label: "Wrote one script from the drafts", title: made.data.title, scenes: scenesOfCut(now, said, made, idFor, pictures), looks, places, filmLook, cast: [...knownIn(now).filter(({ data }) => data.likeness !== "blocked"), ...fresh], credits: { pitchId: made.id, wroteBy: made.data.writer.vendor } };
}

/** Exactly two more scenes after the ones that are there. The one the director chose writes them or nobody does, because anybody else would be news to them. */
async function goOn(ctx: JobContext, now: Snapshot, asked: More): Promise<Draft> {
  const { folder, signal, progress, jobId, attempt } = ctx;
  if (now.scenes.length === 0) throw new JobError("There is no scene to go on from yet. Start with a picture or a line.");
  const who = await chosenFor(ctx, asked);
  const model = await writerAt(who, signal);
  if (!model) throw new JobError("That writer doesn't work here. Choose another one.");
  progress(0.1, `${toolName(who)} is writing two scenes`);
  // A scene without a look is still a scene. Somebody who is paid for each question isn't asked again, so it would only be lost.
  const checkLooks = isMetered(who) ? () => undefined : lookCheck(now);
  const written = await askFor(
    {
      model, role: page(await readRole("next"), await rolesOfPictures(), await readRole("kit")), shape: more, prompt: morePrompt(now),
      check: (answer) => [checkMore(answer), checkPictures(now, answer.scenes), checkLooks(answer.scenes, answer), checkSwearing(kitFor(now), answer.scenes.flatMap(({ beats }) => beats.map(({ line, action }) => ({ text: line, action }))))].filter(Boolean).join("; ") || undefined,
    },
    { folder, signal, minutes: 4, call: { jobId, attempt, step: "film" } },
  );
  return { label: "Wrote two more scenes", title: "", scenes: written.scenes, looks: written.looks, places: written.places, filmLook: "", cast: [...now.cast, ...now.players], credits: { wroteBy: signed(model).vendor }, goesOn: { isLent: !drawsToo(asked) } };
}

/** How whoever makes scenes describes what we see. The people only when nobody else describes them. */
async function rolesOfPictures(hasLooks = true): Promise<string> {
  return page(...(await Promise.all(["camera", "places", ...(hasLooks ? ["looks"] : [])].map(readRole))));
}

async function writeUp({ folder, signal, progress }: JobContext, now: Snapshot, { pitchId, keptLineIds }: z.infer<typeof fromPitch>): Promise<Draft> {
  const picked = now.get("pitch", pitchId);
  if (!picked) throw new JobError("That pitch isn't there any more. Pick another one.");
  const kept = keptLines(now, keptLineIds);
  progress(0.1, "Turning the pitch into scenes");
  const checkLooks = lookCheck(now);
  const withHisLines = ({ scenes }: Script): WrittenScene[] =>
    scenes.map((scene) => ({ ...scene, beats: scene.beats.map(({ kept: mark, ...beat }) => ({ ...beat, line: kept.get(mark)?.text ?? beat.line.trim() })) }));
  const written = await askFor(
    {
      model: MODELS.script, role: page(await readRole("script"), await rolesOfPictures(), await readRole("kit")), shape: script,
      check: (answer) => [checkKept(answer, kept), checkPictures(now, answer.scenes), checkLooks(withHisLines(answer), answer), checkSwearing(kitFor(now), answer.scenes.flatMap(({ beats }) => beats.map(({ line, action }) => ({ text: line, action }))))].filter(Boolean).join("; ") || undefined,
      prompt: page(briefFor(now), part("Who may not be seen or named", describeUnseen(now)), part("The pitch they picked", describePitch(picked)), part("Lines they kept", [...kept].map(([mark, line]) => `${mark}. ${line.speaker ? `${line.speaker}: ` : ""}“${line.text}”${line.action ? ` (${line.action})` : ""}`))),
    },
    { folder, signal, minutes: 3 },
  );
  return { label: "Wrote the script", title: picked.data.title, scenes: withHisLines(written), looks: written.looks, places: written.places, filmLook: written.filmLook, cast: [...now.cast, ...now.players], picked };
}

/** His own script, cut into scenes. The agent only says where each of his rows goes. */
async function breakDown(ctx: JobContext, now: Snapshot, asked: z.infer<typeof fromHisWords>): Promise<Draft> {
  const { folder, signal, progress } = ctx;
  const { from } = asked;
  const rows = rowsOf(now, from);
  if (rows.length === 0) throw new JobError("There are no words to break into scenes yet.");
  progress(0.1, "Breaking it into scenes");
  const going = findsPeople(now, asked);
  const checkLooks = lookCheck(now, going !== undefined);
  const casting = newcomers(ctx, now, { beats: beatsIn(rows.filter(({ kind }) => kind === "said")), text: rows.map(describeRow) }, going);
  const answer = await askFor(
    {
      model: MODELS.script, role: page(await readRole("breakdown"), await rolesOfPictures(going === undefined)), shape: breakdown, prompt: page(breakdownPrompt(now, rows, from), going ? LOOKS_ELSEWHERE : ""),
      check: (one) => [checkRows(one, rows), checkPictures(now, one.scenes), checkLooks(scenesFrom(one, rows), one)].filter(Boolean).join("; ") || undefined,
    },
    { folder, signal, minutes: 4 },
  );
  return { label: "Broke it into scenes", title: answer.title.trim(), scenes: scenesFrom(answer, rows), looks: answer.looks, places: answer.places, filmLook: answer.filmLook, cast: [...castOf(now, rows), ...(await casting)] };
}

async function land(ctx: JobContext, now: Snapshot, draft: Draft, asked: Input): Promise<Result> {
  const { http, library, writes, projectId, signal } = ctx;
  // Whoever goes on with the film takes nothing out of it.
  const old = draft.goesOn ? [] : now.scenes.filter(({ data }) => data.status !== "approved");
  // He pressed nothing for this one, so it may only take away what no hand of his has touched.
  const isByItself = "from" in asked && (asked.from === "drafts" || (asked.from === "idea" && asked.run !== undefined));
  for (let attempt = 1; ; attempt++) {
    // He may have named the film, kept a line or touched the script while this was being written.
    const latest = await Snapshot.read(http, projectId, signal);
    if (isByItself && hasNewerScript(latest, ctx.jobId, asked.run)) return { sceneIds: [], shotIds: [], replaced: 0 };
    const isNamed = await hasName(library, latest, signal);
    const his = await hisPlaces(library, latest, signal);
    const known = await onlyFound(library, now, latest, signal);
    const { ops, sceneIds, shotIds } = scriptOps({ now: latest, writes, draft, isNamed, his });
    const mayReplace = isUntouched(old, now, latest) && !(isByItself && (await hasHisHand(library, latest.project.id, old, signal)));
    const replaced = mayReplace ? old : [];
    const label = draft.picked && replaced.length > 0 ? "Wrote a new script" : draft.label;
    try {
      await writes.signedBy(WRITERS).change("script", label, [...ops, ...replaced.flatMap(({ id }) => removal(latest, id)), ...(replaced.length > 0 ? leaving(latest, replaced, draft, his, known) : [])]);
      return { sceneIds, shotIds, replaced: replaced.length, ...draft.credits };
    } catch (error) {
      if (!(error instanceof Refused) || error.status !== 409 || attempt === ATTEMPTS) throw error;
    }
  }
}

/** From the first change on. Only then does the API tell about deleted things too, and nothing in a project is older. */
const EVER = 1;
/** More scenes than any script has. */
const MOST_SCENES = 200;

/** What an earlier run of this job already put in the film. Another try would write other words under the same ids. */
async function landedBefore({ library, writes, projectId, signal }: JobContext): Promise<Result | undefined> {
  const all = new Map((await library.changedSince(EVER, signal, projectId)).map((one) => [one.id, one]));
  // A scene he deleted since was still written.
  if (!all.has(writes.idFor("scene/0"))) return undefined;
  const still = (kind: string) => Array.from({ length: MOST_SCENES }, (_, index) => writes.idFor(`${kind}/${index}`)).filter((id) => all.get(id)?.deleted === false);
  return { sceneIds: still("scene"), shotIds: still("shot"), replaced: 0 };
}

/** Whether he asked for another script after this one, such as "Write it" on a draft. His choice wins. */
function hasNewerScript(now: Snapshot, jobId: string, mine: string | undefined): boolean {
  return now.list("job").some(({ id, data }) => data.type === "write" && id > jobId && (mine === undefined || data.input.run !== mine) && ["queued", "running", "succeeded"].includes(data.status));
}

/** Whether he ever changed one of these scenes himself, or anything that is or was in them. */
async function hasHisHand(library: Library, projectId: string, scenes: readonly EntityOf<"scene">[], signal: AbortSignal): Promise<boolean> {
  if (scenes.length === 0) return false;
  const all = await library.changedSince(EVER, signal, projectId);
  const sceneIds = new Set(scenes.map(({ id }) => id));
  const shotIds = new Set(all.flatMap((one) => (one.kind === "shot" && sceneIds.has(one.data.sceneId) ? one.id : [])));
  const theirs = all.filter((one) => sceneIds.has(one.id) || ((one.kind === "beat" || one.kind === "shot") && sceneIds.has(one.data.sceneId)) || (one.kind === "take" && shotIds.has(one.data.shotId)));
  if (theirs.some(({ updatedBy }) => updatedBy.type === "owner")) return true;
  const pasts = await Promise.all(theirs.map(({ id }) => library.history(id, signal)));
  return pasts.flat().some(({ author }) => author.type === "owner");
}

/** The film's places that he changed himself in any way, and those where he said, or took back, who sits where. */
type HisPlaces = { any: ReadonlySet<string>; seating: ReadonlySet<string> };

async function hisPlaces(library: Library, now: Snapshot, signal: AbortSignal): Promise<HisPlaces> {
  const own = now.list("set").filter(({ projectId }) => projectId !== null);
  const pasts = await Promise.all(own.map(async ({ id }) => ({ id, past: await library.history(id, signal) })));
  const his = pasts.map(({ id, past }) => ({ id, past: past.filter(({ author }) => author.type === "owner") })).filter(({ past }) => past.length > 0);
  const isAboutSeats = ({ before, after }: HistoryEntry): boolean => (before?.seating ?? "") !== (after?.seating ?? "");
  return { any: new Set(his.map(({ id }) => id)), seating: new Set(his.filter(({ past }) => past.some(isAboutSeats)).map(({ id }) => id)) };
}

/** Whether he left these scenes and everything in them alone. If not, they stay and the new script goes after them. */
function isUntouched(scenes: readonly EntityOf<"scene">[], before: Snapshot, after: Snapshot): boolean {
  // A voice arriving is not an edit.
  const words = ({ id, data }: EntityOf<"scene" | "beat" | "shot">): string => JSON.stringify([id, { ...data, voiceAssetId: undefined }]);
  const state = (now: Snapshot): string => scenes.flatMap(({ id }) => [now.get("scene", id), ...inside(now, id)].map((one) => (one ? words(one) : ""))).sort().join();
  return state(before) === state(after);
}

/** A film starts out called after the first words of its idea. Once he has typed a title, it is his, whatever it says. */
async function hasName(library: Library, { project }: Snapshot, signal: AbortSignal): Promise<boolean> {
  const past = await library.history(project.id, signal);
  // He may have written a whole script over the idea since. A title that was cut short ends in "…".
  const first = z.safeParse(firstWords, past.at(-1)?.after).data;
  if (!first?.idea.startsWith(first.title.replace(/…$/, ""))) return true;
  return past.some(({ author, before, after }) => author.type === "owner" && before !== null && after !== null && before.title !== after.title);
}

const inside = (now: Snapshot, sceneId: string) => [...now.beatsOf(sceneId), ...now.list("shot").filter(({ data }) => data.sceneId === sceneId)];

function keptLines(now: Snapshot, ids: readonly string[]): Map<string, Line> {
  const all = new Map(now.list("pitch").flatMap(({ data }) => data.lines.map((line) => [line.id, line] as const)));
  const lines = ids.flatMap((id) => all.get(id) ?? []).filter(({ text }) => text !== "");
  return new Map(lines.map((line, index) => [`K${index + 1}`, line]));
}

function checkKept({ scenes }: Script, kept: ReadonlyMap<string, Line>): string | undefined {
  const used = scenes.flatMap(({ beats }) => beats.map((beat) => beat.kept)).filter(Boolean);
  const missing = [...kept.keys()].filter((mark) => !used.includes(mark));
  const twice = used.filter((mark, index) => used.indexOf(mark) !== index);
  const unknown = used.filter((mark) => !kept.has(mark));
  const wrong = [missing.length > 0 && `${missing.join(", ")} missing`, twice.length > 0 && `${twice.join(", ")} used twice`, unknown.length > 0 && `there is no ${unknown.join(", ")}`];
  return wrong.filter(Boolean).join("; ") || undefined;
}

function scriptOps({ now, writes, draft: { scenes: asWritten, looks: described, places: found, filmLook, cast, picked, credits, goesOn, title: name }, isNamed, his }: { now: Snapshot; writes: Writes; draft: Draft; isNamed: boolean; his: HisPlaces }): { ops: Op[]; sceneIds: string[]; shotIds: string[] } {
  const projectId = now.project.id;
  const { fps, stage, type } = now.project.data;
  // His own script and the writers' end the same way. A talk has slides.
  const scenes = type === "presentation" || goesOn ? asWritten : withClosing(asWritten);
  // In a talk his click moves on, unless he said otherwise. Only his own script has that settled.
  const isHisTalk = type === "presentation" && !picked && !credits;
  const frames = (seconds: number): number => Math.max(0, Math.round(seconds * fps));
  const last = now.scenes.at(-1)?.data.order ?? null;
  const orders = ranksBetween(last, null, scenes.length);
  const made = <K extends Kind>(kind: K, id: string, data: DataOf<K>): EntityOf<K> => ({ id, kind, projectId, rev: 1, data, deleted: false, updatedAt: "", updatedBy: { type: "agent", name: WRITERS } });
  const joining = newPeople(now, scenes, described).map((data) => made("character", writes.idFor(`person/${plainName(data.name)}`), data));
  // A talk shows its headings, wherever he says them.
  const building = type === "presentation" ? [] : newPlaces(now, scenes, found).map((data) => made("set", writes.idFor(`place/${plainName(data.name)}`), data));
  const sets = [...now.list("set"), ...building];
  const people = new Map([...cast, ...joining].map(({ id, data }) => [plainName(data.name), id]));
  const written = scenes.map((one, index): NewScene => {
    const { beats, title, action, sound } = one;
    const sceneId = writes.idFor(`scene/${index}`);
    const setId = type === "presentation" ? undefined : called(sets, one.place)?.id;
    const scene: DataOf<"scene"> = { order: orders[index] ?? "", title, action, sound, status: "open", ...(setId && { setId }), ...(one.ways && { ways: one.ways }), ...(one.way && { way: one.way }) };
    const places = ranksBetween(null, null, beats.length);
    return {
      written: one,
      scene: made("scene", sceneId, scene),
      beats: beats.map((beat, at) => {
        const { line } = beat;
        const speaker = beat.speaker.trim();
        const isSpoken = line !== "" && speaker.toLowerCase() !== "on screen";
        const characterId = people.get(plainName(speaker));
        const timed: DataOf<"beat">["advance"] = isSpoken || beat.seconds <= 0 ? { type: "auto" } : { type: "frames", frames: Math.max(1, frames(beat.seconds)) };
        const { advance: his, gapFrames, ...kept } = beat.kept ?? {};
        // "auto" in a film is only what every line starts with.
        const advance = his && (isHisTalk || his.type !== "auto") ? his : isHisTalk ? { type: "cue" as const } : timed;
        const data: DataOf<"beat"> = {
          sceneId, order: places[at] ?? "", line, action: beat.action.trim(), gapFrames: gapFrames || frames(beat.pause), alternates: [],
          advance, ...(characterId && { characterId }), ...kept, ...(speaker && { speaker }),
        };
        return made("beat", writes.idFor(`beat/${index}/${at}`), data);
      }),
    };
  });
  if (goesOn?.isLent) standIns(now, written);
  const shots = firstShots(now, joining, written, (step) => writes.idFor(step));
  const create = ({ id, kind, data }: { id: string; kind: Kind; data: object }): Op => ({ op: "create", kind, id, projectId, data: { ...data } });
  const ops: Op[] = [...[...joining, ...building].map(create), ...written.flatMap(({ scene, beats }) => [scene, ...beats].map(create)), ...shots.map((shot) => create({ kind: "shot", ...shot }))];
  // Everything else here changes something that is in the film already.
  if (goesOn) return { ops, sceneIds: written.map(({ scene }) => scene.id), shotIds: shots.map(({ id }) => id) };
  for (const pitch of picked ? now.list("pitch") : []) {
    if (pitch.id === picked?.id) ops.push(patchOf(pitch, { status: "picked" }));
    else if (pitch.data.status === "picked") ops.push(patchOf(pitch, { status: "ready" }));
  }
  if (type !== "presentation") for (const { set, seating } of newSeating(now, found, his.seating)) ops.push(patchOf(set, { seating }));
  const title = isNamed ? "" : name;
  // A talk has no pictures to draw. What he or the product says about the look is never replaced.
  const look = type === "presentation" || lookOf(now) ? "" : filmLook.trim();
  if (stage === "idea" || title || look) ops.push(patchOf(now.project, { ...(stage === "idea" && { stage: "writing" }), ...(title && { title }), ...(look && { look }) }));
  return { ops, sceneIds: written.map(({ scene }) => scene.id), shotIds: shots.map(({ id }) => id) };
}

/** The old script goes in the same step that brings the new one, so one undo brings it back. */
function removal(now: Snapshot, sceneId: string): Op[] {
  const scene = now.get("scene", sceneId);
  return [...inside(now, sceneId), ...(scene ? [scene] : [])].map(({ id, rev }) => ({ op: "delete", id, baseRev: rev }));
}

/** Whom an earlier script brought along and the director did nothing with. Every sketch is a change to them, so it takes their history to know. */
async function onlyFound(library: Library, before: Snapshot, now: Snapshot, signal: AbortSignal): Promise<ReadonlySet<string>> {
  const found = now.list("character").filter(({ id, data }) => before.has(id) && (data.stage === "mockup" || data.stage === "extra") && data.likeness !== "blocked" && !data.mockups?.some(({ note }) => note));
  const pasts = await Promise.all(found.map(async ({ id }) => ({ id, past: await library.history(id, signal) })));
  return new Set(pasts.filter(({ past }) => !past.some(({ author }) => author.type === "owner")).map(({ id }) => id));
}

/** Whoever and wherever came with the script that goes, unless he did something with them or they are still in the film. Only he may let go of a real person he has seen. */
function leaving(now: Snapshot, replaced: readonly EntityOf<"scene">[], { scenes }: Draft, his: HisPlaces, found: ReadonlySet<string>): Op[] {
  const staying = now.scenes.filter(({ id }) => !replaced.some((one) => one.id === id));
  const left = staying.flatMap(({ id }) => inside(now, id));
  const names = new Set([...left.flatMap((one) => (one.kind === "beat" ? one.data.speaker ?? "" : [])), ...scenes.flatMap(({ beats, who }) => [...beats.map(({ speaker }) => speaker), ...who])].map(plainName));
  // A cameraman who only walks through the picture is in no list.
  const words = ` ${plainName(scenes.map(({ title, action, beats }) => [title, action, ...beats.map((beat) => `${beat.line} ${beat.action}`)].join(" ")).join(" ").replace(/[()]/g, " "))} `;
  const ids = new Set(left.flatMap((one) => (one.kind === "beat" ? one.data.characterId ?? [] : one.data.characterIds)));
  const isOurs = ({ projectId, updatedBy }: EntityOf<"character"> | EntityOf<"set">): boolean => projectId !== null && updatedBy.name === WRITERS;
  const people = now.list("character").filter((one) => (found.has(one.id) || (isOurs(one) && one.rev === 1 && one.data.likeness === "fictional")) && !ids.has(one.id) && !names.has(plainName(one.data.name)) && !words.includes(` ${plainName(one.data.name)} `));
  const used = new Set([...staying.map(({ data }) => data.setId), ...left.map((one) => (one.kind === "shot" ? one.data.setId : undefined)), ...scenes.map(({ place }) => called(now.list("set"), place)?.id)]);
  const places = now.list("set").filter((one) => isOurs(one) && !his.any.has(one.id) && !used.has(one.id));
  return [...people, ...places]
    .map(({ id, rev }) => ({ op: "delete", id, baseRev: rev }));
}
