import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { genuiPrompt } from "../../../web/src/genui/catalog.ts";
import { parseEntities, syncResponse } from "../../../web/src/protocol/index.ts";
import { spliceyAnswer, type SpliceyAnswer, type SpliceyContext } from "../../../web/src/protocol/splicey.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { openSession } from "../agents/session.ts";
import { Overtaken } from "../agents/types.ts";
import type { JobContext } from "../job.ts";
import { detail, log } from "../log.ts";
import type { Session } from "../providers/types.ts";
import { forThePage, shownOf, withIds } from "./answer.ts";
import { SpliceyDesk } from "./desk.ts";
import { Hands, SPLICEY } from "./hands.ts";
import { brought, Screen } from "./screen.ts";
import { Studio } from "./studio.ts";

/** He may play a film or answer the door. After this he closes, and the next turn waits a little longer. */
const IDLE_MS = 1_800_000;
/** From here on what he remembers makes him slower. A new one is told the last of it. */
const MOST_TURNS = 40;
/** How much of the conversation a new one hears. */
const REMEMBERED = 12;
/** A turn with many tools takes a while, and one that waits for the director's page longer. */
const PATIENCE_MS = 300_000;
const SAY_MS = 100;
const HELLO = "(the director called you and has said nothing yet. Answer with one word: here.)";

/** The Mac stopped in the middle of it. "Do the rest" is a turn of its own, with the screen as it is then. */
const CUT_OFF: SpliceyAnswer = { reply: "The Mac stopped while I was at this, so part of it may be done already. Shall I look, and do only what is missing?", offers: [{ label: "Look, and do the rest" }], about: [], changeIds: [] };

/** What he is doing while he says nothing. */
const DOING: Readonly<Record<string, string>> = {
  find: "Looking for it", read: "Reading", look: "Looking at the picture", change: "Changing it", start_job: "Getting it made", press: "Pressing it", snapshot: "Looking at the page", act: "Changing it", go_to: "Going there", undo: "Taking it back",
};

type Mind = { session: Session; desk: SpliceyDesk; studio: Studio; folder: string; /** What he changed, for `undo`. */ changes: string[]; turns: number; /** He has not heard of the turns before he was opened. */ isNew: boolean; hasSaidHello: boolean };

/** Who he is, and what he can put in an answer besides words. */
export const roleOfSplicey = async (): Promise<string> => page(await readRole("splicey"), part("Cards", [genuiPrompt(), CARD_NAMES]));

const CARD_NAMES = "In a card too, an id is the short name you know, such as `person2` or `take4`. What is on a card doesn't count towards your 60 words.";

/** The one conversation the director has with Splicey, over the whole studio. */
export class Splicey {
  private readonly workDir: string;
  private mind: Promise<Mind> | undefined;
  private idle: NodeJS.Timeout | undefined;
  /** Ends the turn that is under way, when the director says something else. */
  private current: AbortController | undefined;

  constructor(workDir: string) {
    this.workDir = workDir;
  }

  /** When the key goes down. By the time he has said it, somebody is there. */
  async wake(ctx: JobContext): Promise<void> {
    const mind = await this.open(ctx);
    if (mind.hasSaidHello || mind.turns > 0 || !mind.session.isIdle) return;
    mind.hasSaidHello = true;
    // What the director says waits behind this. On a busy Mac it has to come late, and not go down with it.
    await mind.session.ask("hello", HELLO, ctx.signal, { patienceMs: PATIENCE_MS }).catch((error: unknown) => {
      if (!(error instanceof Overtaken)) throw error;
    });
  }

  /** What the director said, and everything that comes of it. */
  async say(ctx: JobContext, prompt: string, context: SpliceyContext): Promise<SpliceyAnswer> {
    this.current?.abort(new Overtaken("They went on."));
    const turn = new AbortController();
    this.current = turn;
    const signal = AbortSignal.any([ctx.signal, turn.signal]);
    clearTimeout(this.idle);
    const voice = new Voice(ctx);
    let blocks: readonly string[] = [];
    let hands: Hands | undefined;
    let reply = (): string => shownOf(blocks);
    try {
      const mind = await this.open(ctx);
      const { studio, desk } = mind;
      reply = () => withIds(shownOf(blocks), studio.names);
      const { map, marks, pictures = [] } = context;
      await studio.refresh(signal, map?.projectId);
      // His screen is from before, and nobody knows how far this got. Doing it all again could cut a second line, or buy twice.
      if (studio.isSecondTry(ctx.jobId)) return CUT_OFF;
      if (map) studio.sawOn(map);
      const screen = map && new Screen(map, studio.names);
      hands = new Hands(studio, ctx, signal, screen, mind.changes, pictures);
      const put = await Promise.all(pictures.map(async (id) => ({ id, image: await hands?.brought(id) })));
      const images = put.flatMap(({ image }) => image ?? []);
      const before = mind.isNew ? studio.names.short(await this.earlier(ctx)) : "";
      const words = page(before, screen?.describe(marks) ?? "", brought(put.map(({ id, image }) => ({ id, isSeen: image !== undefined })), studio.names), part("The director says", prompt));
      const mine = hands;
      await mind.session.ask("turn", words, signal, {
        images, patienceMs: PATIENCE_MS,
        onBegin: () => {
          desk.hands = mine;
          desk.onCall = (name) => voice.do(DOING[name]);
        },
        onText: (all) => {
          blocks = [...all];
          voice.say(withIds(shownOf(all), studio.names));
        },
      });
      mind.isNew = false;
      mind.turns += 1;
      return { reply: reply(), ...forThePage(blocks.at(-1) ?? "", studio.names, hands.screen), changeIds: hands.changeIds };
    } catch (error) {
      ctx.signal.throwIfAborted();
      if (!turn.signal.aborted && !(error instanceof Overtaken)) throw error;
      return { reply: reply(), offers: [], about: [], changeIds: hands?.changeIds ?? [], isCutShort: true };
    } finally {
      voice.stop();
      turn.abort(new Overtaken("That turn is over."));
      if (this.current === turn) {
        this.current = undefined;
        this.rest();
      }
    }
  }

  async close(): Promise<void> {
    clearTimeout(this.idle);
    this.current?.abort(new Overtaken("They are closing."));
    const mind = this.mind;
    this.mind = undefined;
    await mind?.then(leave).catch((error: unknown) => log("could not close Splicey", { error: detail(error) }));
  }

  private async open(ctx: JobContext): Promise<Mind> {
    const known = this.mind;
    const mind = await known?.catch(() => undefined);
    if (mind?.session.isOpen && (mind.turns < MOST_TURNS || !mind.session.isIdle)) return mind;
    // Two can find him gone at once. The first one brings the next.
    if (this.mind !== known) return this.open(ctx);
    if (mind) void leave(mind).catch((error: unknown) => log("could not close Splicey", { error: detail(error) }));
    this.mind = this.start(ctx);
    return this.mind;
  }

  private async start(ctx: JobContext): Promise<Mind> {
    const folder = join(this.workDir, "splicey", crypto.randomUUID());
    await mkdir(folder, { recursive: true });
    let desk: SpliceyDesk | undefined;
    try {
      desk = await SpliceyDesk.open();
      const studio = new Studio(ctx.http.signedBy(SPLICEY));
      const session = await openSession(MODELS.splicey, { role: await roleOfSplicey(), folder, tools: desk.url });
      return { session, desk, studio, folder, changes: [], turns: 0, isNew: true, hasSaidHello: false };
    } catch (error) {
      // Nobody else knows of these two yet.
      await desk?.close();
      await rm(folder, { recursive: true, force: true, maxRetries: 3 }).catch((left: unknown) => log("could not clear up after Splicey", { error: detail(left) }));
      throw error;
    }
  }

  /** What they said to each other before he was opened, as the studio kept it. */
  private async earlier({ http, jobId, signal }: JobContext): Promise<string> {
    const { entities } = await http.json(syncResponse, "/api/sync?scope=studio", { signal });
    const said = parseEntities(entities).flatMap((one) => {
      if (one.kind !== "job" || one.id === jobId || one.data.type !== "crew") return [];
      const input = heard.safeParse(one.data.input).data;
      const answer = spliceyAnswer.safeParse(one.data.result).data;
      return input && answer ? [{ id: one.id, prompt: input.prompt, ...answer }] : [];
    }).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(-REMEMBERED);
    return part("Earlier in this conversation", said.map(({ prompt, reply, offers, isCutShort }) => [`Director: ${prompt}`, `You: ${reply}${isCutShort ? " (the director went on before you were done.)" : ""}`, ...(offers.length > 0 ? [`You offered: ${offers.map(({ label }) => `“${label}”`).join(", ")}`] : [])].join("\n")));
  }

  private rest(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.close(), IDLE_MS);
    this.idle.unref();
  }
}

const heard = z.object({ prompt: z.string(), context: z.object({ ask: z.literal("splicey"), step: z.literal("say") }) });

async function leave({ session, desk, folder }: Mind): Promise<void> {
  await session.close();
  await desk.close();
  await rm(folder, { recursive: true, force: true, maxRetries: 3 });
}

/** Passes on what he says while he says it. Each time all of it so far, and never two at once. */
class Voice {
  private readonly ctx: JobContext;
  private next: { reply: string; doing?: string } | undefined;
  private last = { reply: "" } as { reply: string; doing?: string };
  private isBusy = false;
  private isOver = false;

  constructor(ctx: JobContext) {
    this.ctx = ctx;
  }

  say(reply: string): void {
    this.send({ reply });
  }

  do(doing: string | undefined): void {
    if (doing) this.send({ reply: this.last.reply, doing });
  }

  stop(): void {
    this.isOver = true;
  }

  private send(words: { reply: string; doing?: string }): void {
    if (words.reply === this.last.reply && words.doing === this.last.doing) return;
    this.last = words;
    this.next = words;
    if (!this.isBusy) void this.pass();
  }

  private async pass(): Promise<void> {
    this.isBusy = true;
    const { http, jobId, lease, signal } = this.ctx;
    while (this.next && !this.isOver && !signal.aborted) {
      const words = this.next;
      this.next = undefined;
      // Losing one does no harm. The next has all of it, and the end is in the result.
      await http.send(`/api/worker/jobs/${jobId}/said`, { method: "POST", json: { lease, ...words }, signal, patienceMs: 0, timeoutMs: 5_000 }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, SAY_MS));
    }
    this.isBusy = false;
  }
}

