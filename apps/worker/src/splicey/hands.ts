import { readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { drawnFrom, freeDrawings, isDrawing, whyHeld } from "../../../web/src/production/drawing.ts";
import { shotsInOrder, takeInFilm } from "../../../web/src/production/read.ts";
import { money } from "../../../web/src/protocol/credits.ts";
import { CREDIT, type EntityOf, type JobInputs, type JobType, type Kind, newId, type Op } from "../../../web/src/protocol/index.ts";
import { type Ask, askAnswer, type AskAnswer } from "../../../web/src/protocol/splicey.ts";
import { scenesOf, timesOf } from "../../../web/src/story/read.ts";
import { Refused } from "../http.ts";
import type { JobContext } from "../job.ts";
import { controlsInWords, Screen } from "./screen.ts";
import type { Studio } from "./studio.ts";
import type { Result, Tool } from "./tools.ts";

/** How Splicey signs what he does himself. */
export const SPLICEY = "Splicey";
const MOST_READ = 20;
const MOST_LOOKED = 6;
/** What the page makes for the whole studio too, whatever film is open. */
const OF_THE_STUDIO: ReadonlySet<Kind> = new Set<Kind>(["project", "campaign", "brand", "character", "set"]);
/** A picture dropped in a moment ago is still being prepared. */
const READY_WITHIN_MS = 15_000;
/** The studio answers "not yet" after 25 seconds. */
const ASK_TIMEOUT_MS = 40_000;

const text = z.string();
const maybe = z.optional;
const KINDS = ["project", "character", "set", "scene", "beat", "shot", "take", "cut", "asset", "brand", "campaign", "note", "job", "pitch", "approval"] as const satisfies readonly Kind[];
const FACES = ["neutral", "happy", "sad", "angry", "surprised", "afraid"] as const;
const PLACES = ["front", "threeQuarter", "side", "back", "face", "hands", "pose"] as const;

const op = z.object({ op: z.enum(["create", "patch", "delete"]), id: maybe(text), kind: maybe(z.enum(KINDS)), projectId: maybe(z.nullable(text)), patch: maybe(z.record(text, z.unknown())), data: maybe(z.record(text, z.unknown())) });
const shapes = {
  find: z.object({ words: maybe(text), kind: maybe(z.enum(KINDS)), projectId: maybe(text) }),
  read: z.object({ ids: z.array(text) }),
  look: z.object({ ids: z.array(text) }),
  change: z.object({ label: text, ops: z.array(op).check(z.minLength(1)) }),
  start_job: z.discriminatedUnion("type", [
    z.object({ type: z.literal("face_or_side"), input: z.object({ characterId: text, place: z.enum(PLACES), feeling: maybe(z.enum(FACES)), over: maybe(text), notes: z.array(text).check(z.minLength(1), z.maxLength(3)) }) }),
    z.object({ type: z.literal("sheet"), input: z.object({ characterId: text }) }),
    z.object({ type: z.literal("sketches"), input: z.object({ characterId: text, note: maybe(text), pictures: maybe(z.array(text)) }) }),
    z.object({ type: z.literal("draw"), input: z.object({ shotIds: z.array(text).check(z.minLength(1)), change: maybe(text) }) }),
    z.object({ type: z.literal("place"), input: z.object({ setId: text }) }),
    z.object({ type: z.literal("drafts"), input: z.object({ projectId: text }) }),
    z.object({ type: z.literal("panel"), input: z.object({ cutId: text }) }),
    z.object({ type: z.literal("render"), input: z.object({ projectId: text, cutId: maybe(text) }) }),
    z.object({ type: z.literal("price"), input: z.object({ shotIds: z.array(text).check(z.minLength(1)) }) }),
  ]),
  press: z.object({ name: text, price: maybe(z.number()), text: maybe(text), pictures: maybe(z.array(text)) }),
  snapshot: z.object({}),
  act: z.object({ ref: text, action: z.enum(["press", "setValue", "setOpen"]), value: maybe(z.union([z.string(), z.number(), z.boolean()])) }),
  go_to: z.object({ page: text }),
  undo: z.object({ changeId: maybe(text) }),
} as const satisfies Record<Tool, z.ZodMiniType>;

const revert = z.object({ entities: z.array(z.unknown()) });

/** Something he can't do that way. The message is for him. */
class No extends Error {}

/** What Splicey can do in one turn. When the turn is over, so are they. */
export class Hands {
  /** The screen as he knows it. It changes when he goes to another page. */
  screen: Screen | undefined;
  private readonly studio: Studio;
  private readonly ctx: Pick<JobContext, "http" | "files" | "jobId" | "lease">;
  private readonly signal: AbortSignal;
  /** What he changed in this turn, the oldest first. */
  readonly changeIds: string[] = [];
  /** The same in all of this conversation. */
  private readonly changes: string[];
  /** The pictures the director put with what he said now. */
  private readonly pasted: readonly string[];

  constructor(studio: Studio, ctx: Pick<JobContext, "http" | "files" | "jobId" | "lease">, signal: AbortSignal, screen: Screen | undefined, changes: string[], pasted: readonly string[] = []) {
    this.studio = studio;
    this.ctx = ctx;
    this.signal = signal;
    this.screen = screen;
    this.changes = changes;
    this.pasted = pasted;
  }

  async do(name: Tool, given: unknown): Promise<Result> {
    if (this.signal.aborted) return no("The director said something else, so this turn is over.");
    const read = shapes[name].safeParse(this.studio.names.long(given));
    if (!read.success) return no(z.prettifyError(read.error));
    try {
      // The name was compared just now, and each method takes what its own shape gives.
      const said = await (this[name] as (args: unknown) => Promise<string | Result>).call(this, read.data);
      return typeof said === "string" ? yes(this.studio.names.short(said)) : said;
    } catch (error) {
      if (this.signal.aborted) return no("The director said something else, so this turn is over.");
      if (error instanceof No || error instanceof Refused) return no(this.studio.names.short(error.message));
      throw error;
    }
  }

  /** As Splicey, for this turn. */
  private get http() {
    return this.ctx.http.signedBy(SPLICEY, this.ctx.lease);
  }

  private there<K extends Kind>(kind: K, id: string): EntityOf<K> {
    const found = this.studio.get(id);
    if (found?.kind !== kind) throw new No(`There is no ${kind} called ${id}.`);
    // `kind` was just compared, which is the pairing the union describes.
    return found as EntityOf<K>;
  }

  private async find(args: z.infer<typeof shapes.find>): Promise<string> {
    await this.studio.refresh(this.signal, args.projectId);
    // Without a film it means all of them, also those nobody has talked about.
    if (!args.projectId) await this.studio.refreshAll(this.signal);
    return this.studio.find(args);
  }

  private async read({ ids }: z.infer<typeof shapes.read>): Promise<string> {
    await this.studio.refresh(this.signal);
    for (const id of ids) if (this.studio.get(id)?.kind === "project") await this.studio.refresh(this.signal, id);
    // Which films somebody is in is written in the films.
    if (ids.some((id) => this.studio.get(id)?.kind === "character")) await this.studio.refreshAll(this.signal);
    return ids.slice(0, MOST_READ).map((id) => this.studio.read(id)).join("\n\n");
  }

  private async look({ ids }: z.infer<typeof shapes.look>): Promise<Result> {
    await this.studio.refresh(this.signal);
    const shown = await Promise.all(ids.slice(0, MOST_LOOKED).map(async (id): Promise<Result["content"]> => {
      const asset = this.pictureOf(id);
      const name = this.studio.names.of(id);
      if (!asset) return [{ type: "text", text: `${name} has no picture.` }];
      // Whether it may go out depends on what is in it, and only its film tells.
      if (asset.projectId) await this.studio.refresh(this.signal, asset.projectId);
      if (!this.studio.mayShow(asset)) return [{ type: "text", text: `${name} stays in ALM, so you can't look at it. Somebody or something in it is blocked or private.` }];
      const picture = await this.load(asset);
      return picture ? [{ type: "text", text: `${name}:` }, picture] : [{ type: "text", text: `${name} isn't ready to look at yet.` }];
    }));
    return { content: shown.flat() };
  }

  /** The picture of anything that has one: a file, a take, what a scene or a shot shows now, or somebody's front. */
  private pictureOf(id: string): EntityOf<"asset"> | undefined {
    const one = this.studio.get(id);
    const asset = (assetId: string | undefined) => {
      const found = assetId === undefined ? undefined : this.studio.get(assetId);
      return found?.kind === "asset" ? found : undefined;
    };
    if (one?.kind === "asset") return one;
    if (one?.kind === "take") return asset(one.data.assetId);
    if (one?.kind === "character") {
      const front = one.data.sheet?.find(({ place }) => place === "front");
      return asset(front?.assetId ?? front?.candidateIds.at(-1) ?? one.data.mockups?.at(-1)?.assetId ?? one.data.referenceAssetIds[0]);
    }
    if (one?.kind === "set") return asset(one.data.referenceAssetIds[0] ?? one.data.emptyAssetId);
    if (!one?.projectId || (one.kind !== "scene" && one.kind !== "shot")) return undefined;
    const film = this.studio.film(one.projectId);
    const scene = one.kind === "scene" ? one : film.get("scene", one.data.sceneId);
    const take = one.kind === "shot" ? takeInFilm(film, one) : film.get("take", timesOf(film, one.projectId).opensOn.get(id));
    return asset(take?.data.assetId ?? scene?.data.frameAssetId);
  }

  /** A picture that the director put with his words just now. Nothing when it may not go out, or can't be looked at. */
  async brought(id: string): Promise<Awaited<ReturnType<Hands["load"]>>> {
    for (const until = performance.now() + READY_WITHIN_MS; ; await sleep(400, undefined, { signal: this.signal })) {
      const asset = this.studio.get(id);
      if (asset?.kind !== "asset" || !this.studio.mayShow(asset)) return undefined;
      if (asset.data.derived.proxy || asset.data.media !== "image" || performance.now() > until) return this.load(asset);
      await this.studio.refresh(this.signal);
    }
  }

  /** The small copy of a picture, or a frame of a clip. Never the original, which can say where a photo was taken. */
  async load({ data: { derived, media } }: EntityOf<"asset">): Promise<{ type: "image"; mimeType: string; data: string } | undefined> {
    const [hash, kept] = media === "image" ? [derived.proxy, "image/webp"] : [derived.poster, "image/jpeg"];
    if (!hash) return undefined;
    const bytes = await readFile(await this.ctx.files.download(hash, kept, this.signal));
    // A picture under the wrong name ends the whole conversation, so the file itself says what it is.
    const mimeType = typeOf(bytes);
    return mimeType === undefined ? undefined : { type: "image", mimeType, data: bytes.toString("base64") };
  }

  private async change({ label, ops }: z.infer<typeof shapes.change>): Promise<string> {
    const made: string[] = [];
    const all = ops.map(({ op: what, id, kind, projectId, patch, data }): Op => {
      if (what === "create") {
        if (!kind || !data) throw new No("A new thing needs its kind and its data.");
        const next = id && !this.studio.get(id) && UUID.test(id) ? id : newId();
        made.push(next);
        return { op: "create", kind, id: next, projectId: projectId ?? (OF_THE_STUDIO.has(kind) ? null : (this.filmHere() ?? null)), data } as Op;
      }
      const known = id === undefined ? undefined : this.studio.get(id);
      if (!id || !known) throw new No(`There is nothing called ${id ?? "that"}.`);
      const baseRev = this.studio.revSeen(id);
      if (baseRev === undefined) throw new No(`Read ${id} first. You haven't seen what it says now.`);
      if (what === "delete") return { op: "delete", id, baseRev };
      if (!patch) throw new No(`Say in \`patch\` what changes in ${id}.`);
      return { op: "patch", id, baseRev, patch } as Op;
    });
    const scenes = new Map<string, Set<string>>();
    for (const one of all) {
      const known = this.studio.get(one.id);
      const sceneId = known?.kind === "scene" ? known.id : known?.kind === "beat" ? known.data.sceneId : one.op === "create" ? (one.data as { sceneId?: string }).sceneId : undefined;
      const film = known?.projectId ?? (one.op === "create" ? one.projectId : null);
      if (sceneId && film) scenes.set(film, (scenes.get(film) ?? new Set()).add(sceneId));
    }
    try {
      await this.send(label, all);
    } catch (error) {
      if (!(error instanceof Refused) || error.status !== 409) throw error;
      await this.studio.refresh(this.signal);
      throw new No(`${error.message} Somebody changed it since you saw it, so read it again and leave their words in.`);
    }
    await this.studio.refresh(this.signal);
    for (const { id } of all) this.studio.saw(id);
    const lengths = [...scenes].map(([film, ids]) => this.studio.lengths(film, ids)).filter(Boolean).join(" ");
    return ["Done, and the director sees it.", lengths, made.length > 0 && `New: ${made.map((id) => this.studio.names.of(id)).join(", ")}.`].filter(Boolean).join(" ");
  }

  private async send(label: string, ops: Op[]): Promise<void> {
    const id = newId();
    await this.http.send("/api/changes", { method: "POST", json: { id, label, ops }, signal: this.signal });
    this.changes.push(id);
    this.changeIds.push(id);
  }

  private filmHere(): string | undefined {
    return this.screen?.map.projectId;
  }

  private async start_job(job: z.infer<typeof shapes.start_job>): Promise<string> {
    await this.studio.refresh(this.signal);
    switch (job.type) {
      case "face_or_side": {
        const { characterId, place, feeling, over, notes } = job.input;
        const person = this.there("character", characterId);
        if (place === "face" && !feeling) throw new No("Say which feeling the face has.");
        if (place === "front" && this.pasted.length > 0) throw new No("This artist never sees the picture the director brought. Use sketches with it in `pictures`, also when some were made before.");
        for (const change of notes) await this.start("develop", person.projectId, { characterId, only: { place, ...(feeling && { feeling }), ...(over && { over }), count: 1, change } });
        return `Started. ${notes.length === 1 ? "One picture comes" : `${notes.length} pictures come`} to choose from, the first in about a minute. The director sees them arrive on ${person.data.name}'s page.`;
      }
      case "sheet": {
        const person = this.there("character", job.input.characterId);
        await this.start("develop", person.projectId, { characterId: person.id });
        return `Started. Whatever is missing on ${person.data.name}'s page is being drawn, a few minutes in all.`;
      }
      case "sketches": {
        const { characterId, note, pictures } = job.input;
        const person = this.there("character", characterId);
        // Only the director asks for somebody he has said yes to. His page does that, as him.
        if (person.data.stage !== "mockup") return this.askPage({ do: "again", characterId, ...(note && { change: note }), ...(pictures && { pictures }) });
        const wish = (note || pictures) && { note: { sentences: note ? [{ text: note, marks: [] }] : [], marks: [], ...(pictures && { pictures: pictures.map((assetId) => ({ assetId })) }) } };
        await this.start("mockup", this.filmHere() ?? person.projectId, { characterId, count: 3, ...(note && { change: note }), ...wish });
        return "Started. Three new versions come to choose from, the first in about a minute.";
      }
      case "draw": return this.draw(job.input);
      case "place": {
        const place = this.there("set", job.input.setId);
        const { emptyAssetId } = place.data;
        const film = place.projectId ?? this.filmHere();
        if (!film) throw new No("A place is drawn in the look of a film, and the director isn't in one. Ask which film it is for, or go to it first.");
        await this.start("place", film, { setId: place.id, ...(emptyAssetId && { over: emptyAssetId }) });
        return "Started. It takes about a minute.";
      }
      case "drafts": {
        const { projectId } = job.input;
        await this.studio.refresh(this.signal, projectId);
        const rounds = this.studio.film(projectId).list("pitch", projectId).map(({ data }) => data.round);
        await this.start("pitch", projectId, { round: Math.max(0, ...rounds) + 1, writers: [] });
        return "Started. Three writers each write the film, a few minutes in all.";
      }
      case "panel": {
        const cut = this.there("cut", job.input.cutId);
        await this.start("panel", cut.projectId, { cutId: cut.id, seats: [] });
        return "Started. Five viewers look at it, and their notes come in a few minutes.";
      }
      case "render": {
        const { projectId, cutId } = job.input;
        await this.start("render", projectId, { preset: "review", ...(cutId && { cutId }) });
        return "Started. The file is there in a minute or two.";
      }
      case "price": return this.askPage({ do: "price", shotIds: job.input.shotIds });
    }
  }

  private async start<T extends JobType>(type: T, projectId: string | null, input: JobInputs[T]): Promise<void> {
    await this.http.send("/api/jobs", { method: "POST", json: { id: newId(), type, projectId, input }, signal: this.signal });
  }

  /** The storyboard's pictures again: from what the scenes say now, or the same picture with one thing different. */
  private async draw({ shotIds, change }: { shotIds: string[]; change?: string | undefined }): Promise<string> {
    const all = shotIds.map((id) => {
      const one = this.studio.get(id);
      const first = one?.kind === "scene" && one.projectId ? shotsInOrder(this.studio.film(one.projectId), one.projectId).find(({ data }) => data.sceneId === id) : undefined;
      return first ?? this.there("shot", id);
    });
    const [film] = new Set(all.map(({ projectId }) => projectId));
    if (!film || all.some(({ projectId }) => projectId !== film)) throw new No("Draw the shots of one film at a time.");
    const store = this.studio.film(film);
    const order = shotsInOrder(store, film).filter((shot) => all.some(({ id }) => id === shot.id));
    const drawings = freeDrawings(store, film, order, order.map(() => newId()), undefined, change ? { sentences: [{ text: change, marks: [] }], marks: [] } : undefined);
    const refused: string[] = [];
    // They wait for the first still of their set, or for a frame in 3D.
    const together = new Set(order.map(({ id }) => id));
    const waiting = order.filter(({ id }) => !drawings.some(({ shotId }) => shotId === id)).flatMap((shot) => whyHeld(store, shot, undefined, together) ?? []);
    const held: EntityOf<"shot">[] = [];
    for (const drawing of drawings) {
      const scene = scenesOf(store, film).find(({ id }) => id === store.get("shot", drawing.shotId)?.data.sceneId);
      const shot = store.get("shot", drawing.shotId);
      const shown = shot && takeInFilm(store, shot);
      try {
        await this.start("draw", film, change && shown && isDrawing(store, shown) ? drawnFrom(store, shot, shown, change, drawing) : drawing);
        if (shot?.data.pickedTakeId && scene?.data.status !== "approved") held.push(shot);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        refused.push(`${scene?.id ?? drawing.shotId}: ${error.message}`);
      }
    }
    const started = drawings.length - refused.length;
    // One he went back to stands in the way of the new one.
    try {
      if (held.length > 0) await this.send("Draw it again", held.map(({ id, rev }) => ({ op: "patch", id, baseRev: rev, patch: { pickedTakeId: null } })));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      refused.push("The director had picked an older picture there, and that one stays up until they pick the new one.");
    }
    if (started === 0) throw new No([...refused, ...waiting].join(" ") || "There is nothing to draw in those.");
    return [`Started ${started} ${started === 1 ? "drawing" : "drawings"}, about a minute each, four at a time. The director sees them arrive.`, ...refused, ...waiting].join(" ");
  }

  private async press({ name, price, ...more }: z.infer<typeof shapes.press>): Promise<string> {
    const thing = this.screen?.find(name);
    if (!thing) throw new No(`Nothing on the director's screen is called ${name}.`);
    if (thing.isFinal) throw new No("That can't be undone, so only the director presses it. Tell them where it is.");
    if (thing.centicredits !== undefined && price === undefined) throw new No(`That costs ${money(thing.unit ?? "credits", thing.centicredits)}. Say the price in \`price\`, and only when the director knew it and said yes.`);
    if (!thing.press && !thing.takes) throw new No(`${name} can't be pressed.`);
    return this.askPage({ do: "press", name: thing.name, ...(price !== undefined && { centicredits: Math.round(price * CREDIT), ...(thing.unit && { unit: thing.unit }) }), ...more });
  }

  private snapshot(): Promise<string> {
    return this.askPage({ do: "snapshot" });
  }

  /** The page decides whether this is safe. It sees the control as it is now. */
  private act({ ref, action, value }: z.infer<typeof shapes.act>): Promise<string> {
    return this.askPage({ do: "act", ref: ref.trim().replace(/^\[|\]$/g, ""), action, ...(value !== undefined && { value }) });
  }

  private go_to({ page }: z.infer<typeof shapes.go_to>): Promise<string> {
    // A path has short names inside it.
    const whole = page.replace(/[a-z]+\d+/g, (word) => this.studio.names.idOf(word) ?? word);
    return this.askPage({ do: "goTo", page: whole });
  }

  private async undo({ changeId = this.changes.at(-1) }: z.infer<typeof shapes.undo>): Promise<string> {
    if (!changeId) throw new No("There is nothing of yours to take back.");
    const isOfThisTurn = this.changeIds.includes(changeId);
    const id = newId();
    await this.http.json(revert, `/api/changes/${changeId}/revert`, { method: "POST", json: { id }, signal: this.signal });
    // Taking something back is a change too. When it was of this turn, there is nothing left of either.
    for (const all of [this.changes, this.changeIds]) if (all.includes(changeId)) all.splice(all.lastIndexOf(changeId), 1);
    if (!isOfThisTurn) this.changeIds.push(id);
    await this.studio.refresh(this.signal);
    return "Taken back.";
  }

  /** What only the director's page can do. It does it as the director, once, and says how it went. */
  private async askPage(ask: Ask): Promise<string> {
    const id = newId();
    const answer = await this.waitFor(id, ask);
    // First what is there, and then what to call it.
    await this.studio.refresh(this.signal, answer.map?.projectId ?? undefined);
    if (answer.map) {
      this.screen = new Screen(answer.map, this.studio.names);
      this.studio.sawOn(answer.map);
    }
    const price = answer.centicredits === undefined ? "" : money(answer.unit ?? "credits", answer.centicredits);
    const said = [answer.says, price && !answer.says.includes(price) && `It costs ${price}.`, answer.map && `\n\n${this.screen?.describe()}`, answer.controls && `\n${controlsInWords(answer.controls, answer.hasMore)}`].filter(Boolean).join(" ");
    if (!answer.isDone) throw new No(said);
    return said;
  }

  private async waitFor(id: string, ask: Ask): Promise<AskAnswer> {
    const { jobId, lease, http } = this.ctx;
    for (;;) {
      const call = { method: "POST" as const, json: { lease, id, ask }, signal: this.signal, timeoutMs: ASK_TIMEOUT_MS };
      try {
        const said = await http.read(`/api/worker/jobs/${jobId}/ask`, call, async (response): Promise<unknown> => (response.status === 204 ? undefined : response.json()));
        if (said !== undefined) return z.object({ answer: askAnswer }).parse(said).answer;
      } catch (error) {
        if (error instanceof Refused && error.code === "nobody_there") throw new No("The director's page didn't answer, so nothing was done.", { cause: error });
        if (error instanceof Refused && error.code === "unclear") throw new No("The director's page took it on and never said how it went. It may be done, so look before you try again. Never press something that costs twice.", { cause: error });
        throw error;
      }
    }
  }
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** Which of the kinds that a model can look at this is, by how the file begins. */
function typeOf(bytes: Buffer): string | undefined {
  const start = bytes.toString("latin1", 0, 12);
  return start.startsWith("\xff\xd8\xff") ? "image/jpeg" : start.startsWith("\x89PNG") ? "image/png" : start.startsWith("RIFF") && start.endsWith("WEBP") ? "image/webp" : start.startsWith("GIF8") ? "image/gif" : undefined;
}
const yes = (said: string): Result => ({ content: [{ type: "text", text: said }] });
const no = (said: string): Result => ({ content: [{ type: "text", text: said }], isError: true });
