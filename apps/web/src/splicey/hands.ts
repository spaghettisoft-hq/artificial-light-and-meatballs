import { flushSync } from "react-dom";
import { askAgain, castingFor } from "../casting/casting";
import { comingFor, type Person } from "../casting/people";
import type { Wish } from "../cards/note";
import { isGoing, workOf } from "../crew/jobs";
import { carry } from "../media";
import { landings, listening } from "../memo";
import { Booking } from "../production/booking";
import { money } from "../protocol/credits";
import { unitOf } from "../protocol/providers";
import type { Ask, AskAnswer, AskEvent } from "../protocol/splicey";
import { commandsNow, isKeyboardHeld, runCommand } from "../shell/commands";
import { go, here } from "../shell/router";
import type { Store } from "../store";
import { pressAs, pressingNow } from "../ui/pressing";
import { elementAt, executeUiAction, isDirectorTyping, type UiAnswer } from "./agent";
import { controlsNow } from "./controls";
import { tryLook } from "./map";
import type { Seen } from "./map/look";
import { type Known, mayPress } from "./price";
import { isPrivateHere, STAYS } from "./private";

/** What the director said that an ask is about, and what he knew by then. */
export type Told = { words: string; known: Known };
type Host = {
  /** The id of this page. */
  page: string;
  told: (jobId: string) => Told | undefined;
  /** Shows what is about to be pressed, or nothing any more. */
  point: (name: string | undefined) => void;
  /** The director's own steps in the film that came of it. */
  did: (jobId: string, changeIds: readonly string[]) => void;
};

/** The director sees what is pressed before it is. */
const POINT_MS = 350;
/** The page is quiet for this long, and then it has done what the press led to. */
const QUIET_MS = 200;
const SETTLE_MS = 2_500;
/** A quote comes from a Mac that may be asleep. The studio waits a minute for an answer. */
const PRICE_MS = 45_000;
const TRIES = 4;
/** Longer than the studio takes to say yes or no. */
const TAKEN_MS = 8_000;
/** What the director does with their own hands. */
const TOUCHES = ["pointerdown", "keydown", "input", "drop"] as const;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const no = (says: string): AskAnswer => ({ isDone: false, says });

/** What only the director's page can do for Splicey: press, use a control, go somewhere, ask for a price, make somebody again. One thing at a time, and each once. */
export class Hands {
  private readonly known = new Set<string>();
  /** The changes that the press under way made. */
  private made: string[] = [];
  private queue: Promise<void> = Promise.resolve();
  private readonly stop: () => void;

  constructor(private readonly store: Store, private readonly host: Host) {
    this.stop = store.asks.on((event) => {
      // It comes once more after each reconnect.
      if (event.page !== host.page || this.known.has(event.id)) return;
      this.known.add(event.id);
      this.queue = this.queue.then(() => this.handle(event)).catch((error: unknown) => console.error(error));
    });
  }

  close(): void {
    this.stop();
  }

  private async handle({ id, jobId, ask }: AskEvent): Promise<void> {
    const told = this.host.told(jobId);
    if (!told) return;
    try {
      await this.store.api.takeAsk(id, this.host.page);
    } catch {
      // Too late, or nobody knows whether it is taken. Then nothing is done.
      return;
    }
    this.made = [];
    const notice = this.store.notice?.id;
    const answer = await this.act(ask, told).catch((error: unknown) => {
      console.error(error);
      return no("Something went wrong on the page while doing it. Look at the screen before you try again.");
    });
    this.host.did(jobId, this.made);
    const news = this.store.notice?.id !== notice ? this.store.notice?.text : undefined;
    const map = ask.do === "price" || ask.do === "snapshot" || isPrivateHere(this.store) ? undefined : tryLook(this.store)?.map;
    await this.tell(id, { ...answer, says: news ? `${answer.says} ALM says: ${news}` : answer.says, ...(map && { map }) }, told.words);
  }

  /** It is done, so the answer goes again until it is there. */
  private async tell(id: string, answer: AskAnswer, words: string): Promise<void> {
    for (let tries = 0; tries < TRIES; tries += 1) {
      try {
        return await this.store.api.answerAsk(id, { page: this.host.page, answer, words });
      } catch {
        await wait(500 * 2 ** tries);
      }
    }
  }

  private async act(ask: Ask, told: Told): Promise<AskAnswer> {
    // He may lead the director away from there.
    if (ask.do !== "goTo" && isPrivateHere(this.store)) return no(STAYS);
    if (ask.do === "price") return this.price(ask.shotIds);
    // A film is on for other people, and nothing of the director's work may show there.
    if (isKeyboardHeld()) return no("The director is showing something to other people right now, so nothing on the page is touched.");
    if (ask.do === "goTo") return this.goTo(ask.page);
    if (ask.do === "again") return this.again(ask);
    if (ask.do === "snapshot") return this.snapshot();
    if (ask.do === "act") return this.use(ask, told);
    return this.press(ask, told);
  }

  private snapshot(): AskAnswer {
    const { controls, hasMore } = controlsNow();
    return { isDone: true, says: controls.length === 0 ? "Nothing here can be used with `act` now." : "These can be used now.", controls, ...(hasMore && { hasMore }) };
  }

  /** Through the UI SDK, which knows sliders and choices. What costs or can't be undone never goes this way, whatever the director said. */
  private async use({ ref, action, value }: Extract<Ask, { do: "act" }>, { words }: Told): Promise<AskAnswer> {
    if (action !== "press" && value === undefined) return no(`Say in \`value\` what to set it to. ${action === "setOpen" ? "It is true or false." : ""}`.trim());
    const element = elementAt(ref);
    const name = element && [...(tryLook(this.store)?.seen.values() ?? [])].find((seen) => seen.element === element || seen.press === element)?.thing.name;
    if (name !== undefined) {
      this.host.point(name);
      await wait(POINT_MS);
      this.host.point(undefined);
    }
    return this.follow(() => executeUiAction({ ref, action, ...(value !== undefined && { args: [value] }) }, words));
  }

  private async press({ name, centicredits, unit, text, pictures = [] }: Extract<Ask, { do: "press" }>, { words, known }: Told): Promise<AskAnswer> {
    const find = () => tryLook(this.store)?.seen.get(name);
    const there = find();
    if (!there) return no(`There is no “${name}” on the screen now. Here is what there is.`);
    if (there.act) {
      if (text !== undefined || pictures.length > 0) return no(`“${name}” is out of view. Bring it on the screen first, by pressing it.`);
      await this.run(there.act);
      return { isDone: true, says: `“${there.thing.label ?? name}” is on the screen now. Nothing else was pressed.` };
    }
    this.host.point(name);
    await wait(POINT_MS);
    // As it is now, and not as it was when he began to point.
    const seen = find();
    this.host.point(undefined);
    if (!seen) return no(`“${name}” went away before it was pressed.`);
    const { thing } = seen;
    const target = seen.press ?? seen.element;
    const isCommand = thing.is === "command";
    const isTheirs = thing.isFinal === true || seen.element?.closest("[data-final]") != null;
    // A field or a place for pictures is changed without a press.
    if (isTheirs && (text !== undefined || pictures.length > 0)) return no(`Only the director can do this: ${thing.press ?? thing.label ?? name}.`);
    if (text !== undefined) return this.write(seen, text);
    if (pictures.length > 0) return this.drop(seen, pictures);
    if (!thing.press || (!isCommand && !target)) return no(`“${thing.label ?? name}” can’t be pressed now${thing.state ? `. It is ${thing.state}` : ""}.`);
    const verdict = mayPress({ ...thing, isFinal: isTheirs }, spends(seen), centicredits === undefined ? undefined : { centicredits, unit }, known);
    if (!verdict.isFine) {
      const { isFine: _, ...answer } = verdict;
      return { isDone: false, ...answer };
    }
    await this.run(() => pressAs({ limit: verdict.limit, words, unit: verdict.unit }, () => (isCommand ? runCommand(commandOf(seen)) : target?.click())));
    return { isDone: true, says: `Pressed “${thing.label ?? name}”.` };
  }

  /** What is in a field is replaced, as when the director types over it, and Cmd+Z brings it back. */
  private async write({ thing, element }: Seen, text: string): Promise<AskAnswer> {
    const field = element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement ? element : element?.querySelector<HTMLTextAreaElement>("textarea");
    if (thing.takes !== "text" || !field) return no(`“${thing.label ?? thing.name}” takes no words${thing.state ? `. It is ${thing.state}` : ""}.`);
    if (document.activeElement === field) return no("The director’s caret is in that field, so it stays as it is.");
    await this.run(() => {
      field.focus({ preventScroll: true });
      flushSync(() => {
        // React listens to the browser's own setter.
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set?.call(field, text);
        field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
      });
      // Many fields save when he leaves them, and only what they know of by then.
      field.blur();
    });
    return { isDone: true, says: "Written." };
  }

  /** The same as when the director drags them there from the library. */
  private async drop({ thing, element }: Seen, assetIds: readonly string[]): Promise<AskAnswer> {
    if (thing.takes !== "pictures" || !element) return no(`“${thing.label ?? thing.name}” takes no pictures.`);
    if (!assetIds.every((id) => this.store.get("asset", id))) return no("One of these pictures isn’t in the studio.");
    const dataTransfer = new DataTransfer();
    carry(dataTransfer, { kind: "asset", ids: [...assetIds] }, "Pictures");
    let isTaken = false;
    await this.run(() => {
      for (const type of ["dragenter", "dragover", "drop"]) isTaken = !element.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    });
    return isTaken ? { isDone: true, says: `Put there: ${assetIds.length === 1 ? "one picture" : `${assetIds.length} pictures`}.` } : no("It didn’t take them.");
  }

  /**
   * Does it, and waits until the page has come to rest. Only what changes in that very moment belongs to it. The director
   * may be writing somewhere at the same time, and his words are not taken back with it.
   */
  private run(act: () => void): Promise<void> {
    const { store } = this;
    return this.settled(() => {
      store.endBurst();
      const before = new Set(store.steps.map(({ changeId }) => changeId));
      act();
      store.endBurst();
      this.made.push(...store.steps.filter(({ changeId, mine }) => mine && !before.has(changeId)).map(({ changeId }) => changeId));
    });
  }

  /**
   * The same for what begins a moment later and may go on in an effect or after a wait, as with the UI SDK. A change
   * belongs to it when it is made while a press from code runs. A later one does too, unless the director has touched the
   * page since, is typing or is talking, or words they said before have come in. Then it may be theirs, and Cmd+Z alone
   * takes it back. When it was refused there is nothing to wait for, and only what a press made is its own.
   */
  private async follow(act: () => Promise<UiAnswer>): Promise<UiAnswer> {
    const { store } = this;
    store.endBurst();
    const known = new Set(store.steps.map(({ changeId }) => changeId));
    const landed = landings();
    const made: { changeId: string; isPressed: boolean }[] = [];
    let isDone = false;
    let isTouched = false;
    const touch = (event: Event) => {
      if (event.isTrusted) isTouched = true;
    };
    const collect = (isPressed: boolean, isOurs: boolean) => {
      const found = store.steps.filter(({ changeId, mine }) => mine && !known.has(changeId)).map(({ changeId }) => changeId);
      if (found.length === 0) return;
      for (const changeId of found) known.add(changeId);
      if (!isOurs) return;
      made.push(...found.map((changeId) => ({ changeId, isPressed })));
      // Whatever the director types next is a step of its own.
      store.endBurst();
    };
    const isTheirs = () => isTouched || isDirectorTyping() || listening() !== undefined || landings() !== landed;
    // The store tells of a change right before it becomes a step.
    const stop = store.subscribe(() => {
      const isPressed = pressingNow() !== undefined;
      const isOurs = isPressed || !isTheirs();
      queueMicrotask(() => collect(isPressed, isOurs));
    });
    for (const type of TOUCHES) window.addEventListener(type, touch, true);
    try {
      const answer = await this.settled(act, (done) => done.isDone);
      ({ isDone } = answer);
      return answer;
    } finally {
      stop();
      for (const type of TOUCHES) window.removeEventListener(type, touch, true);
      this.made.push(...made.filter(({ isPressed }) => isDone || isPressed).map(({ changeId }) => changeId));
    }
  }

  /** Does it, and waits until nothing moves on the page any more, unless nothing was done. */
  private async settled<T>(act: () => T | Promise<T>, isWorthWaiting: (done: T) => boolean = () => true): Promise<T> {
    let last = performance.now();
    const observer = new MutationObserver((changes) => {
      if (changes.some(({ target }) => !(target instanceof Element ? target : target.parentElement)?.closest(".splicey"))) last = performance.now();
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
    try {
      const done = await act();
      if (!isWorthWaiting(done)) return done;
      const since = performance.now();
      do await wait(50);
      while (performance.now() - last < QUIET_MS && performance.now() - since < SETTLE_MS);
      return done;
    } finally {
      observer.disconnect();
    }
  }

  private async goTo(page: string): Promise<AskAnswer> {
    // Only within ALM.
    if (!/^\/(?![/\\])/.test(page)) return no("That is no page of ALM. A page is a path such as /projects.");
    if (page === location.pathname + location.search) return { isDone: true, says: "The director is there already." };
    await this.run(() => go(page, { isHere: true }));
    if (isPrivateHere(this.store)) return { isDone: true, says: STAYS };
    return { isDone: true, says: "There now. This is what is on the screen." };
  }

  private async price(shotIds: readonly string[]): Promise<AskAnswer> {
    const shots = shotIds.flatMap((id) => this.store.get("shot", id) ?? []);
    const [first] = shots;
    if (!first?.projectId || shots.length < shotIds.length || shots.some(({ projectId }) => projectId !== first.projectId)) return no("These are not all shots of one film that is open here. Go to the film first.");
    // Not the one the page has, where the director may be choosing.
    const found = await Promise.race([new Booking(this.store, first.projectId).askPrice(shotIds), wait(PRICE_MS).then(() => ({ why: "The Mac that asks for prices isn’t answering. It may be asleep." }))]);
    if ("why" in found) return no(found.why);
    const { total, provider } = found.price;
    const unit = unitOf(provider);
    return { isDone: true, says: `${shots.length === 1 ? "That shot" : `These ${shots.length} shots`} would cost ${money(unit, total)}. Nothing is bought.`, centicredits: total, ...(unit === "usd" && { unit }) };
  }

  private async again({ characterId, change = "", pictures = [] }: Extract<Ask, { do: "again" }>): Promise<AskAnswer> {
    const { store } = this;
    const person = store.get("character", characterId);
    if (!person) return no("Nobody with that id is in the cast.");
    const name = person.data.name || "That person";
    if (person.data.likeness === "blocked") return no(`${name} is blocked, so nobody draws them.`);
    if (!pictures.every((id) => store.get("asset", id))) return no("One of these pictures isn’t in the studio.");
    const projectId = this.filmOf(person);
    if (!projectId) return no(`${name} is in no film that is open here. Go to a film they are in first.`);
    if (comingFor(store, projectId, person)) return no(`New versions of ${name} are on their way already.`);
    const said: Wish = { sentences: change ? [{ text: change, marks: [] }] : [], marks: [], ...(pictures.length > 0 && { pictures: pictures.map((assetId) => ({ assetId })) }) };
    const up = castingFor(store, projectId).upOf(person);
    await this.run(() => void askAgain(store, projectId, person, said, up));
    // Only what the studio has taken on is on its way.
    const asked = () => workOf(store, "mockup", projectId).findLast(({ input }) => input.characterId === characterId);
    for (const until = performance.now() + TAKEN_MS; asked()?.status === "waiting" && performance.now() < until; ) await wait(50);
    const work = asked();
    if (!work || !isGoing(work)) return no(`The studio didn’t take that on, so no new versions of ${name} are being drawn.${work?.error ? ` ${work.error}` : ""}`);
    if (work.status === "waiting") return no(`The studio can’t be reached. The new versions of ${name} are asked for as soon as it is back, and none are on their way yet.`);
    return { isDone: true, says: `New versions of ${name} are being drawn. It is free and takes a few minutes. The director chooses among them on the storyboard, under “The people”.` };
  }

  /** The film on the screen when they are in it, or else the newest they are in. */
  private filmOf({ id }: Person): string | undefined {
    const place = here();
    const films = this.store.list("project").filter(({ data }) => !data.archived && data.casting?.some(({ characterId }) => characterId === id));
    const shown = place.kind === "project" ? films.find((film) => film.id === place.id) : undefined;
    return (shown ?? films.filter((film) => this.store.hasProject(film.id)).toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0])?.id;
  }
}

const COMMAND = "command ";
const commandOf = ({ key }: Seen): string => key.slice(COMMAND.length);

/** It costs something, whether or not anybody knows how much. */
const spends = (seen: Seen): boolean => (seen.thing.is === "command" ? commandsNow().some(({ id, spends: costs }) => id === commandOf(seen) && costs) : (seen.press ?? seen.element)?.dataset.cost !== undefined);
