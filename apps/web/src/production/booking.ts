import { useSyncExternalStore } from "react";
import * as z from "zod/mini";
import { Emitter } from "../player/emitter";
import { type EntityOf, newId, quoteResult } from "../protocol";
import { unitOf } from "../protocol/providers";
import { isWithin, pressingNow } from "../ui/pressing";
import { RequestError, type Store } from "../store";
import type { Shot } from "../story/read";
import { type Model, PROVIDER } from "./models/models";
import { type Approval, shotName } from "./read";
import { turnedDown } from "./fallback";
import { isBought, quoteItems } from "./locked";
import { isOutdated } from "./outdated";
import { modelFor, recipeFor, recipeKey, suggested } from "./recipe";
import { castShots, isCastKnown } from "./shots";
import { standingOf } from "./standing";
import { stillRecipe } from "./drawing";
import { recordingOf, voiceRecipe } from "./voices";
import { keepLocal, readLocal } from "../store/local";

/** Lines to record, and the voice for each: beat id to voice id. */
export type Lines = ReadonlyMap<string, string>;

/** How many takes a shot gets, when that is more than one. */
export type Takes = ReadonlyMap<string, number>;

/** A price that was asked for. The job with this id holds the answer. */
export type Quote = { id: string; key: string; shotIds: readonly string[]; lines: Lines };

const SEND_MS = 4_000;
/** The last price that was asked for in a film, so that it is still there after a reload. */
const KEPT = "alm.price.";
const kept = z.object({ id: z.string(), key: z.string(), shotIds: z.array(z.string()).check(z.minLength(1)) });

type State = {
  chosen: ReadonlySet<string>;
  takes: Takes;
  /** It is the plan for the whole film, and nothing he chose himself. */
  isPlan: boolean;
  lines: Lines;
  /** It is for drawings of these shots, for the storyboard. */
  stills: boolean;
  quote?: Quote | undefined;
  /** Why there is no price, or why nothing started. */
  trouble?: string | undefined;
  /** The dialog is open: for this price, or for a request the crew made. */
  asking?: "price" | { approvalId: string } | undefined;
  /** Something is on its way to the studio. */
  busy: boolean;
};

/** In what its provider counts in. `left` is what he has there, when it says so. */
export type Price = { provider: string; total: number; left?: number | undefined };

const NO_LINES: Lines = new Map();
const ONE_EACH: Takes = new Map();

/** Choosing shots and paying for them, for one film. It outlives the room, so a price isn't asked for twice. */
export class Booking {
  private readonly changes = new Emitter<void>();
  private sending: { id: string; done: Promise<Quote | undefined> } | undefined;
  private state: State = { chosen: new Set(), takes: ONE_EACH, isPlan: false, lines: NO_LINES, stills: false, busy: false };

  constructor(
    private readonly store: Store,
    private readonly projectId: string,
  ) {}

  readonly subscribe = this.changes.on;
  readonly get = (): State => this.state;

  toggle(id: string): void {
    const chosen = new Set(this.state.chosen);
    if (!chosen.delete(id)) chosen.add(id);
    this.choose([...chosen]);
  }

  choose(ids: readonly string[], lines: Lines = NO_LINES, stills = false): void {
    this.set({ chosen: new Set(ids), takes: ONE_EACH, isPlan: false, lines, stills, trouble: undefined });
  }

  /** The whole film, with more than one take of some shots. */
  plan(ids: readonly string[], takes: Takes): void {
    this.set({ chosen: new Set(ids), takes, isPlan: true, lines: NO_LINES, stills: false, trouble: undefined });
  }

  /** Which shots are chosen and what each one asks for. Two shots can ask for the same thing, and a price is only for its own. */
  key(): string {
    return this.keyOf(this.state);
  }

  private keyOf({ chosen, takes, lines, stills }: Pick<State, "takes" | "lines" | "stills"> & { chosen: Iterable<string> }): string {
    const wanted = (shot: Shot) => (stills ? stillRecipe(this.store, shot, "paid") : recipeKey(this.store, shot));
    return JSON.stringify([this.shots(chosen).map((shot) => [shot.id, wanted(shot), takes.get(shot.id) ?? 1]), this.voices(lines)]);
  }

  /** Asks what the chosen shots cost, unless that is already on its way. */
  async price(): Promise<Quote | undefined> {
    const { chosen, takes, lines, stills } = this.state;
    const shots = this.shots(chosen);
    const key = this.key();
    if (shots.length + lines.size === 0) return undefined;
    const known = this.state.quote;
    // One that is still being sent may not get there, so whoever asks again waits with the first.
    if (known?.key === key && !this.failure()) return this.sending?.id === known.id ? this.sending.done : known;
    const quote = { id: newId(), key, shotIds: shots.map(({ id }) => id), lines };
    this.set({ quote, trouble: undefined });
    const isPlain = !stills && lines.size === 0 && takes.size === 0;
    keepLocal(KEPT + this.projectId, isPlain ? JSON.stringify({ id: quote.id, key, shotIds: quote.shotIds }) : null);
    const done = this.ask(quote, shots, takes, stills);
    this.sending = { id: quote.id, done };
    return done;
  }

  /**
   * The price that was asked for before this page opened, while it is still for the very same thing and nothing was
   * bought with it. Asking again would send the pictures again.
   */
  keptPrice(): Quote | undefined {
    const known = kept.safeParse(parsed(readLocal(KEPT + this.projectId))).data;
    if (!known) return undefined;
    const { id, key, shotIds } = known;
    const job = this.store.get("job", id);
    if (!job || job.data.status === "failed" || job.data.status === "cancelled" || isBought(this.store, id)) return undefined;
    if (!shotIds.every((shot) => this.store.get("shot", shot)) || this.keyOf({ chosen: shotIds, takes: ONE_EACH, lines: NO_LINES, stills: false }) !== key) return undefined;
    return { id, key, shotIds, lines: NO_LINES };
  }

  /** Goes on with it where the last page left off. */
  resume(quote: Quote): void {
    this.set({ chosen: new Set(quote.shotIds), takes: ONE_EACH, isPlan: false, lines: NO_LINES, stills: false, quote, trouble: undefined, asking: "price" });
  }

  /** Resolves to the quote once the studio has it, or to nothing when it doesn't. */
  private async ask(quote: Quote, shots: readonly Shot[], many: Takes, stills: boolean): Promise<Quote | undefined> {
    try {
      castShots(this.store, shots);
      await this.sent();
      // Without this the studio would price a shot, and later send it, without checking somebody's likeness.
      if (!shots.every((shot) => isCastKnown(this.store, shot))) throw new Error("The studio hasn't heard who is in the shot.");
      if (!stills && new Set(shots.map((shot) => modelFor(this.store, shot).model.provider)).size > 1) throw new Mixed();
      const takes = await Promise.all(shots.map(async (shot) => ({ shotId: shot.id, recipe: stills ? stillRecipe(this.store, shot, "paid") : await recipeFor(this.store, shot) })));
      // The first take of every shot goes before the second of any, so the whole film is there soonest.
      const more = takes.flatMap((item) => Array.from({ length: (many.get(item.shotId) ?? 1) - 1 }, () => item));
      const items = [...takes, ...more, ...this.voices(quote.lines)];
      this.store.take(await this.store.api.quote({ id: quote.id, projectId: this.projectId, items }));
      return quote;
    } catch (error) {
      if (this.state.quote === quote) this.set({ quote: undefined, trouble: sentenceOf(error) });
      return undefined;
    }
  }

  /** Shows him what these shots cost, whatever he approved before. For shots that he has not seen yet. */
  async showPrice(ids: readonly string[], { stills = false } = {}): Promise<void> {
    this.choose(ids, NO_LINES, stills);
    if (this.unclear(ids, [])) return;
    this.set({ asking: "price" });
    await this.price();
  }

  /** The same shot by somebody else, after a filter turned it down. Its new price is on the screen, and only his yes to that buys it. */
  async requote(shot: Shot, { id }: Model): Promise<void> {
    this.store.change("Choose a model", (tx) => tx.patch("shot", shot.id, { model: suggested(this.store, shot).model.id === id ? null : id }));
    await this.showPrice([shot.id]);
  }

  /** Starts these shots. It asks him first, unless an approval he gave still covers them. */
  async shoot(ids: readonly string[], lines: Lines = NO_LINES): Promise<void> {
    const pressing = pressingNow();
    this.choose(ids, lines);
    if (this.unclear(ids, lines.keys())) return;
    const covers = this.approvals(ids, lines);
    if (covers.length === 0) this.set({ asking: "price" });
    const quote = await this.price();
    if (!quote || covers.length === 0) return;
    this.set({ busy: true });
    const price = await this.arrival(quote);
    this.set({ busy: false });
    // It may have become unclear while the price was on its way.
    if (!price || this.state.quote !== quote || this.unclear(ids, lines.keys())) return;
    const room = this.roomFor(price.total, ids, lines, price.provider);
    // For Splicey only what the director agreed to goes out. Anything else asks him.
    if (room && (!pressing || isWithin(pressing, price.total, unitOf(price.provider)))) await this.start(() => this.store.api.addToApproval(room.id, quote.id), { orAsks: true });
    else this.set({ asking: "price" });
  }

  /** His click. The cap is what he saw. */
  async approve(capCenticredits: number, basis: string, what?: string): Promise<void> {
    const { quote, stills } = this.state;
    const pressing = pressingNow();
    if (this.isTooMuch(capCenticredits, this.provider())) return;
    if (!quote || this.state.busy || this.unclear(quote.shotIds, quote.lines.keys())) return;
    // What had this price has changed since, so the yes was to something else.
    if (quote.key !== this.key()) return;
    // One drawing is all a scene wants. Another device may have ordered it while he looked at the price.
    if (stills && this.shots(quote.shotIds).some((shot) => standingOf(this.store, shot).type === "running")) {
      this.close();
      this.store.say("That is being drawn already, so nothing more was bought.");
      return;
    }
    const id = newId();
    const reason = what ?? `${countOf(quote.shotIds.length, quote.lines.size)}, from Produce`;
    this.set({ asking: undefined });
    await this.start(async () => {
      this.store.take(await this.store.api.askApproval({ id, quoteId: quote.id, capCenticredits, reason, basis }));
      return this.store.api.decideApproval(id, { decision: "approved", capCenticredits, ...(pressing && { words: pressing.words }) });
    });
  }

  /** Answers a request that waits: one that the crew made, or one from here whose yes never got there. */
  async decide(approvalId: string, decision: "approved" | "declined"): Promise<void> {
    const asked = this.store.get("approval", approvalId);
    if (decision === "approved" && asked && (!this.canStart(asked) || this.isTooMuch(asked.data.capCenticredits, asked.data.provider))) return;
    const pressing = pressingNow();
    this.set({ asking: undefined });
    await this.start(() => this.store.api.decideApproval(approvalId, { decision, ...(pressing && { words: pressing.words }) }));
  }

  /** Splicey pressed it, and the director never agreed to this much. */
  private isTooMuch(hundredths: number, provider: string): boolean {
    const pressing = pressingNow();
    if (!pressing || isWithin(pressing, hundredths, unitOf(provider))) return false;
    this.store.say("Nothing was bought, because you hadn’t agreed to that price.");
    return true;
  }

  /**
   * Says so when nobody knows yet whether an earlier try at one of these was charged. Until he settles that,
   * nothing for it is sent, whichever button or approval asks, because it could be paid for twice.
   */
  unclear(shotIds: Iterable<string>, beatIds: Iterable<string>): string | undefined {
    const { store } = this;
    const shot = this.shots(shotIds).find((one) => standingOf(store, one).type === "unknown");
    const beat = [...beatIds].flatMap((id) => store.get("beat", id) ?? []).find((one) => recordingOf(store, one).type === "unknown");
    if (!shot && !beat) return undefined;
    const name = shot && shotName(store, shot);
    const what = beat && !shot ? `the last recording of “${beat.data.line}”` : `the last take${name ? ` of ${name}` : ""}`;
    return `Nobody knows yet whether ${what} was charged. Say what the provider’s history shows, and then it can be made again.`;
  }

  /** Whether a yes to this request would buy something that has changed since. The studio can't leave out only that. */
  isOutdated(approval: Approval): boolean {
    return isOutdated(this.store, approval);
  }

  /** Whether a request has anything left to buy. The studio leaves out what is unclear, and the rest goes on. */
  canStart(approval: Approval): boolean {
    const { shotIds, beatIds = [] } = approval.data;
    if (this.isOutdated(approval)) return false;
    return shotIds.some((id) => !this.unclear([id], [])) || beatIds.some((id) => !this.unclear([], [id]));
  }

  /**
   * Says no to what was asked for from here about this shot and never answered, because a new price takes its place.
   * Otherwise there would be two to say yes to. What an agent asked for stays the director's to answer.
   */
  replaceRequest(shotId: string): void {
    const old = this.store.list("approval", this.projectId).filter(({ data, updatedBy }) => data.status === "requested" && updatedBy.type === "owner" && data.shotIds.join() === shotId && !data.beatIds?.length);
    // One that doesn't get there stays in the Queue, where it can be answered.
    for (const { id } of old) void this.store.api.decideApproval(id, { decision: "declined" }).then((entities) => this.store.take(entities), () => undefined);
  }

  /** What these shots would cost, and nothing else happens. Ask a booking of your own, or his choice is gone. */
  async askPrice(ids: readonly string[]): Promise<{ price: Price } | { why: string }> {
    const unclear = this.unclear(ids, []);
    if (unclear) return { why: unclear };
    this.choose(ids);
    const quote = await this.price();
    const price = quote && (await this.arrival(quote));
    return price ? { price } : { why: this.state.trouble ?? this.store.get("job", quote?.id)?.data.error ?? "There is no price for these right now." };
  }

  open(asking: NonNullable<State["asking"]>): void {
    this.set({ asking });
  }

  close(): void {
    // Produce offers whatever is still chosen, and a drawing is not for there.
    if (this.state.stills) this.choose([]);
    this.set({ asking: undefined });
  }

  /** Who the price is from, as the quote has it. Before there is one, it is whoever would be asked for it. */
  provider(): string {
    const { quote, chosen, stills } = this.state;
    const [asked] = quote && quote.key === this.key() ? quoteItems(this.store, quote.id) : [];
    return asked?.recipe.provider ?? (stills ? PROVIDER : this.makerOf(chosen));
  }

  /** Who makes these shots. A voice is from the one who has them all. */
  private makerOf(shotIds: Iterable<string>): string {
    const [first] = this.shots(shotIds);
    return first ? modelFor(this.store, first).model.provider : PROVIDER;
  }

  /**
   * The approvals that could pay for these shots at this provider, whatever is left in them. One from before a filter
   * turned one of them down covers it no more, because whatever goes out next is something he hasn't seen. The studio has the last
   * word on that, because only it knows when he said yes.
   */
  approvals(shotIds: readonly string[], lines: Lines = NO_LINES, provider = this.makerOf(shotIds)): Approval[] {
    const now = Date.now();
    const refused = turnedDown(this.store, this.projectId, [...shotIds, ...lines.keys()]);
    // One that nothing has touched since the no is from before it, and so is the one that paid for what was turned down.
    const isFromBefore = ({ id, updatedAt }: Approval) => refused.some((job) => job.data.paid?.approvalId === id || Date.parse(updatedAt) < Date.parse(job.updatedAt));
    return this.store.list("approval").filter((approval) => {
      const { projectId, data } = approval;
      const coversAll = shotIds.every((id) => data.shotIds.includes(id)) && [...lines.keys()].every((id) => data.beatIds?.includes(id));
      const isOurs = data.standing || (projectId === this.projectId && coversAll);
      return isOurs && !isFromBefore(approval) && data.status === "approved" && data.provider === provider && Date.parse(data.expiresAt) > now;
    });
  }

  roomFor(total: number, shotIds: readonly string[], lines: Lines = NO_LINES, provider = this.makerOf(shotIds)): Approval | undefined {
    return this.approvals(shotIds, lines, provider).find((approval) => leftIn(this.store, approval) >= total);
  }

  /** With `orAsks` it shows him the price when the studio says that no yes of his covers this. */
  private async start(send: () => Promise<Parameters<Store["take"]>[0]>, { orAsks = false } = {}): Promise<void> {
    this.set({ busy: true, trouble: undefined });
    try {
      this.store.take(await send());
      keepLocal(KEPT + this.projectId, null);
      this.set({ busy: false, chosen: new Set(), takes: ONE_EACH, isPlan: false, lines: NO_LINES, stills: false, quote: undefined });
    } catch (error) {
      if (orAsks && error instanceof RequestError && error.code === "needs_approval") {
        // Nothing was bought with the price, so it is still good.
        this.set({ busy: false, asking: "price" });
        return;
      }
      const trouble = sentenceOf(error);
      // The storyboard has no place that says so.
      if (this.state.stills) this.store.say(trouble);
      this.set({ busy: false, trouble });
    }
  }

  /** The studio has to know a shot before it can price it. Offline, asking for the price says so. */
  private async sent(): Promise<void> {
    this.store.endBurst();
    for (const until = Date.now() + SEND_MS; this.store.waitingCount > 0 && Date.now() < until; ) await new Promise((done) => setTimeout(done, 20));
  }

  private failure(): boolean {
    return this.store.get("job", this.state.quote?.id)?.data.status === "failed";
  }

  /** Resolves when the price is here, or can't come. */
  private arrival({ id }: Quote): Promise<Price | undefined> {
    return new Promise((resolve) => {
      const look = (): void => {
        const job = this.store.get("job", id);
        if (!job || job.data.status === "queued" || job.data.status === "running") return;
        stop();
        resolve(priceIn(job));
      };
      const stop = this.store.subscribe(look);
      look();
    });
  }

  private shots(ids: Iterable<string>): Shot[] {
    return [...ids].flatMap((id) => this.store.get("shot", id) ?? []);
  }

  private voices(lines: Lines) {
    return [...lines].flatMap(([beatId, voiceId]) => {
      const beat = this.store.get("beat", beatId);
      return beat ? [{ beatId, recipe: voiceRecipe(beat, voiceId) }] : [];
    });
  }

  private set(next: Partial<State>): void {
    this.state = { ...this.state, ...next };
    this.changes.emit();
  }
}

/** What an approval can still pay for, after what is spent, set aside and waiting. */
export function leftIn(store: Store, { id, data }: Approval): number {
  const waiting = store
    .list("job")
    .filter((job) => job.data.paid?.approvalId === id && job.data.paid.state === "approved")
    .reduce((sum, job) => sum + (job.data.paid?.quoteCenticredits ?? 0), 0);
  return data.capCenticredits - data.spentCenticredits - data.reservedCenticredits - waiting;
}

const REQUEST = "request-";
/** The spot that opens one request to spend, for a link to it. */
export const requestSpot = (approvalId: string): string => REQUEST + approvalId;
export const requestAt = (open: string | undefined): string | undefined => (open?.startsWith(REQUEST) ? open.slice(REQUEST.length) : undefined);

/** "2 shots", "1 line" or "2 shots and 1 line" */
export function countOf(shots: number, lines: number): string {
  const parts = [[shots, "shot"], [lines, "line"]] as const;
  return parts.flatMap(([n, one]) => (n > 0 ? [`${n} ${n === 1 ? one : `${one}s`}`] : [])).join(" and ");
}

const asked = z.object({ items: z.array(z.object({ recipe: z.object({ provider: z.string() }) })).check(z.minLength(1)) });

/** Two of the shots go to two providers, and one price can't be in both. */
class Mixed extends Error {}

/** The price of everything asked for, once the quote is done. All of it is from one provider, or it can't be added up and there is none. */
export function priceIn(job: EntityOf<"job"> | undefined): Price | undefined {
  const quote = quoteResult.safeParse(job?.data.result).data;
  const providers = new Set(asked.safeParse(job?.data.input).data?.items.map(({ recipe }) => recipe.provider));
  const [provider] = providers;
  if (!quote || provider === undefined || providers.size > 1) return undefined;
  return { provider, total: quote.centicredits.reduce((sum, one) => sum + one, 0), left: quote.balanceCenticredits };
}

const sentenceOf = (error: unknown): string =>
  error instanceof Mixed ? "These shots go to two providers, and a price is from one. Choose the shots of one of them." : error instanceof RequestError ? error.message : "The studio can't be reached, so nothing was sent. Try again in a moment.";

function parsed(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "null");
  } catch {
    return null;
  }
}

const bookings = new WeakMap<Store, Map<string, Booking>>();

export function bookingFor(store: Store, projectId: string): Booking {
  const known = bookings.get(store) ?? new Map<string, Booking>();
  bookings.set(store, known);
  const booking = known.get(projectId) ?? new Booking(store, projectId);
  known.set(projectId, booking);
  return booking;
}

export const useBooking = (booking: Booking): State => useSyncExternalStore(booking.subscribe, booking.get);
