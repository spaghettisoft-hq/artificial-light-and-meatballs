import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, type BrowserType, expect, type Page, test } from "../src/test/browser";
import { base, benchIsCurrent, caretAtEnd, launch, Studio } from "./studio";

/*
 * Random work for as long as it takes: typing, blurs, pauses, a lost connection, a second tab,
 * edits and deletes from the crew and from another device, undo, redo, and the browser closing 0
 * to 50 ms after a key. Every word typed is unique. Each must be on screen, waiting on the device
 * or in the studio's history for ever after, unless the director took it back.
 *
 * Half of it happens in the real Write room, where Return and Backspace also split and join lines.
 * There the crew also changes the very line he is in, just before he cuts it. No cut may go through
 * words he was not looking at.
 * It only looks at what every page has, so a new room can be added to PLACES.
 *
 *   ROUNDS=200 SEED=7 npm run torture      VERBOSE=1 prints each step as it happens
 */
const ROUNDS = Number(process.env.ROUNDS ?? 200);
const SEED = Number(process.env.SEED ?? Date.now() % 100_000);
const PARTS = 8;
const PER_PART = Math.ceil(ROUNDS / PARTS);

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The same numbers for the same seed, so a failure can be run again. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

type Place = "fields" | "script";
const PLACES: readonly Place[] = ["fields", "script"];

type Action = "return" | "join" | "hands" | "type" | "blur" | "pause" | "line" | "crewWrites" | "elsewhere" | "crewDeletes" | "undo" | "redo" | "tab" | "decide" | "close" | "across";
/** Only the script gives these keys a meaning. */
const SCRIPT_KEYS: [Action, number][] = [
  ["return", 10],
  ["join", 5],
  ["hands", 9],
];
const WEIGHTS: [Action, number][] = [
  ["type", 34],
  ["blur", 6],
  ["pause", 9],
  ["line", 9],
  ["crewWrites", 9],
  ["elsewhere", 4],
  ["crewDeletes", 4],
  ["undo", 6],
  ["redo", 4],
  ["tab", 5],
  ["decide", 6],
  ["close", 12],
  ["across", 2],
];

class Torture {
  readonly log: string[] = [];
  private readonly random: () => number;
  private words: string[] = [];
  private readonly names: string[] = [];
  /** Words the director took back, by undo or by choosing the other version. */
  private readonly takenBack = new Set<string>();
  /** Words the studio has in its history, which nothing can take away again. */
  private readonly arrived = new Set<string>();
  private context: BrowserContext | null = null;
  private pages: Page[] = [];
  private offline = false;
  private count = 0;

  constructor(
    private readonly studio: Studio,
    private readonly place: Place,
    private readonly browser: BrowserType,
    private readonly profile: string,
    seed: number,
  ) {
    this.random = randomFrom(seed);
  }

  async run(rounds: number): Promise<void> {
    await this.start();
    for (let round = 0; round < rounds; round += 1) {
      const steps = 3 + Math.floor(this.random() * 5);
      for (let step = 0; step < steps; step += 1) await this.act(this.pick());
      await this.nothingIsLost(`round ${round}`);
    }
    await this.finish();
  }

  private say(line: string): void {
    this.log.push(line);
    if (process.env.VERBOSE) console.log(line);
  }

  private pick(): Action {
    const weights = this.place === "script" ? [...WEIGHTS, ...SCRIPT_KEYS] : WEIGHTS;
    let left = this.random() * weights.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [action, weight] of weights) {
      left -= weight;
      if (left < 0) return action;
    }
    return "type";
  }

  private any<T>(items: readonly T[]): T {
    const item = items[Math.floor(this.random() * items.length)];
    if (item === undefined) throw new Error("There was nothing to pick from.");
    return item;
  }

  private async act(action: Action): Promise<void> {
    const page = this.any(this.pages);
    const lines = await this.linesOn(page);
    // With every line cut there is nothing to work in until something comes back.
    if (lines.length === 0) return this.anotherLine();
    const beat = this.any(lines);
    const note = (text: string) => this.say(`${action} ${text}`);
    switch (action) {
      case "type":
        return this.type(page, beat);
      case "return":
        return this.breakLine(page, beat);
      case "hands":
        return this.underHisHands(page, beat);
      case "join":
        note(`${this.tab(page)} ${this.name(beat)}`);
        return this.press(page, beat, "start", "Backspace");
      case "blur":
        note("");
        return page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
        });
      case "pause": {
        const ms = Math.floor(this.random() * 900);
        note(`${ms}`);
        return wait(ms);
      }
      case "line":
        this.offline = !this.offline;
        note(this.offline ? "off" : "on");
        return void (await this.context?.setOffline(this.offline));
      case "crewWrites":
      case "elsewhere": {
        this.count += 1;
        const text = `${action}${this.count}.`;
        note(`${this.name(beat)} ${text}`);
        return action === "elsewhere" ? this.studio.elsewhere(beat, text) : this.studio.agentWrites(beat, text);
      }
      case "crewDeletes":
        note(this.name(beat));
        return this.studio.agentDeletes(beat);
      case "undo":
      case "redo":
        note(this.tab(page));
        return this.takingBack(page, () => page.keyboard.press(action === "undo" ? "ControlOrMeta+z" : "ControlOrMeta+Shift+z"));
      case "tab":
        return this.toggleTab();
      case "decide":
        return void (await this.decide(page, this.random() < 0.6));
      case "close":
        return this.close();
      case "across":
        return this.acrossTabs();
    }
  }

  /** A short name for a line, the same through the whole run. */
  private name(beat: string): string {
    if (!this.names.includes(beat)) this.names.push(beat);
    return `#${this.names.indexOf(beat)}`;
  }
  private tab = (page: Page) => `tab${this.pages.indexOf(page)}`;

  private linesOn = (page: Page) =>
    page.locator("[data-beat]").evaluateAll((lines) => lines.flatMap((line) => line.getAttribute("data-beat") ?? []));

  private async anotherLine(): Promise<void> {
    const id = randomUUID();
    this.say(`the crew adds ${this.name(id)}`);
    await this.studio.addLine(id);
    await wait(300);
  }

  /** Puts the caret in a line. False when the line went away first, which is not an error. */
  private async enter(page: Page, beat: string): Promise<boolean> {
    const field = this.field(page, beat);
    if ((await field.count()) === 0) return false;
    const reached = await caretAtEnd(field).then(() => true, () => false);
    return reached && (await field.evaluate((element) => element === document.activeElement).catch(() => false));
  }

  private async type(page: Page, beat: string): Promise<void> {
    if (await this.enter(page, beat)) await this.write(page, this.name(beat));
  }

  /** Types a new word wherever the caret is. */
  private async write(page: Page, where: string): Promise<void> {
    this.count += 1;
    const word = `w${this.count}x`;
    this.say(`type ${this.tab(page)} ${where} ${word}`);
    this.words.push(word);
    await page.keyboard.type(` ${word}`, { delay: Math.floor(this.random() * 12) });
    const shown = await page.evaluate(() => (document.activeElement instanceof HTMLTextAreaElement ? document.activeElement.value : "the caret is nowhere"));
    expect(shown, this.story(`${word} is there as soon as it is typed`)).toContain(word);
  }

  private async press(page: Page, beat: string, at: "start" | "end", key: string): Promise<void> {
    if (!(await this.enter(page, beat))) return;
    if (at === "start") await this.field(page, beat).evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(0, 0));
    await page.keyboard.press(key);
  }

  /** Return at the end of a line, then on with the next one, as anybody writes. */
  private async breakLine(page: Page, beat: string): Promise<void> {
    this.say(`return ${this.tab(page)} ${this.name(beat)}`);
    await this.press(page, beat, "end", "Enter");
    if (await page.evaluate(() => document.activeElement instanceof HTMLTextAreaElement)) await this.write(page, "after return");
  }

  /** The crew changes the line his caret is in, and then he cuts it, joins it or pastes into it. */
  private async underHisHands(page: Page, beat: string): Promise<void> {
    const key = this.any(["Enter", "Backspace", "paste"]);
    if (!(await this.enter(page, beat))) return;
    const field = this.field(page, beat);
    // The first line of a scene has nothing above it to join.
    const isFirst = await field.evaluate((element) => !element.closest(".beat")?.previousElementSibling?.matches(".beat"));
    const seen = await field.inputValue();
    if (seen.trim().length < 4 || (key === "Backspace" && isFirst)) return;
    const at = key === "Backspace" ? 0 : 1 + Math.floor(this.random() * (seen.length - 2));
    await field.evaluate((element: HTMLTextAreaElement, to) => element.setSelectionRange(to, to), at);
    this.count += 1;
    const ms = Math.floor(this.random() * 400);
    this.say(`the crew writes hands${this.count}. in ${this.tab(page)} ${this.name(beat)}, and after ${ms} he presses ${key} at ${at}`);
    await this.studio.agentWrites(beat, `hands${this.count}.`);
    await wait(ms);
    const script = `GAIL: p${this.count}a.\nOWNER: p${this.count}b.`;
    if (key === "paste") await field.evaluate(paste, script).catch(() => undefined);
    else await page.keyboard.press(key);
    const now = await this.held(page);
    for (const part of [seen.slice(0, at).trim(), seen.slice(at).trim()]) expect(now, this.story(`${key} cut other words than “${part}”`)).toContain(part);
    // A word he cut through is two words from here on, and both halves were just seen.
    const [left = ""] = /\w*$/.exec(seen.slice(0, at)) ?? [];
    const [right = ""] = /^\w*/.exec(seen.slice(at)) ?? [];
    if (left && right && key !== "Backspace") this.words = this.words.filter((word) => word !== left + right);
    // Nothing is pasted until he has chosen. What was pasted is his.
    if (key === "paste") for (const word of [`p${this.count}a`, `p${this.count}b`]) if (now.includes(word)) this.words.push(word);
  }

  private field = (page: Page, beat: string) =>
    page.locator(`[data-beat="${beat}"] ${this.place === "script" ? ".field-line " : ""}textarea`);

  /** Everything this tab shows of the words: in the fields, beside them, and on the card. */
  private held = (page: Page) =>
    page.evaluate(() => {
      const fields = [...document.querySelectorAll("textarea")].map((element) => element.value);
      const asked = [...document.querySelectorAll(".collision, .lost-words")].map((element) => element.textContent);
      return [...fields, ...asked].join("\n");
    });

  /** Every change on this device that the studio has not taken. */
  private queued = (page: Page): Promise<string[]> =>
    page.evaluate(async () => {
      const journals = Object.keys(localStorage).filter((name) => name.startsWith("alm.journal."));
      const open = indexedDB.open("alm");
      const database = await new Promise<IDBDatabase>((done, fail) => {
        open.onsuccess = () => done(open.result);
        open.onerror = () => fail(open.error);
      });
      const all = database.transaction("outbox").objectStore("outbox").getAll();
      const rows = await new Promise<unknown[]>((done, fail) => {
        all.onsuccess = () => done(all.result);
        all.onerror = () => fail(all.error);
      });
      database.close();
      return [...rows.map((row) => JSON.stringify(row)), ...journals.map((name) => localStorage.getItem(name) ?? "")];
    });

  /** Whatever disappears from a tab while the director does this, he took back. */
  private async takingBack(page: Page, act: () => Promise<unknown>): Promise<void> {
    const before = await this.held(page);
    await act();
    await wait(30);
    const after = await this.held(page);
    const undone = await this.undone();
    for (const word of this.words) {
      if (after.includes(word)) this.takenBack.delete(word);
      else if (before.includes(word) || undone.includes(word)) this.takenBack.add(word);
    }
  }

  /** What waits to be undone. A newer text can be on top of it, and then nothing on screen says that he took it back. */
  private async undone(): Promise<string> {
    type Row = { id: string; revertOf?: string; ops: { patch?: { line?: string }; before?: { line?: string } }[] };
    const rows = (await this.waiting()).flatMap((row) => JSON.parse(row || "[]") as Row | Row[]);
    // An undo that he undid himself takes nothing back.
    const over = new Set(rows.map(({ revertOf }) => revertOf));
    const reverted = new Set(rows.filter(({ id }) => !over.has(id)).map(({ revertOf }) => revertOf));
    // Only the words that came with it. The ones it began with are not taken back.
    return rows.filter(({ id }) => reverted.has(id)).flatMap(({ ops }) => ops.map(({ patch, before }) => (patch?.line ?? "").split(" ").filter((word) => !before?.line?.includes(word)).join(" "))).join(" ");
  }

  private async decide(page: Page, keep: boolean): Promise<boolean> {
    const button = page.locator(".collision, .lost-words").getByRole("button", { name: keep ? /^(Keep mine|Put it back|Try)/ : /^(Use|Let it go)/ }).first();
    if ((await button.count()) === 0) return false;
    this.say(`decide ${this.tab(page)} ${keep ? "mine" : "theirs"}`);
    const press = () => button.click({ timeout: 1500 }).catch(() => undefined);
    if (keep) await press();
    else await this.takingBack(page, press);
    return true;
  }

  private async toggleTab(): Promise<void> {
    const extra = this.pages[1];
    this.say(extra ? "tab closes" : "tab opens");
    if (extra) {
      this.pages = this.pages.slice(0, 1);
      await extra.close();
    } else {
      this.pages.push(await this.open());
    }
  }

  /** The whole browser goes, a moment after a key. */
  private async close(): Promise<void> {
    const page = this.any(this.pages);
    const lines = await this.linesOn(page);
    if (lines.length > 0) await this.type(page, this.any(lines));
    const ms = Math.floor(this.random() * 50);
    this.say(`close after ${ms}`);
    await wait(ms);
    await this.context?.close();
    this.offline = false;
    await this.start();
    await this.nothingIsLost("after a restart");
  }

  /**
   * Without a connection he undoes a word in one tab, writes on in that line in the other, and goes back
   * to a line in the first that still waits for his choice. Then the browser closes. What he wrote last
   * in each line is what he must find, and nothing older on top of it.
   */
  private async acrossTabs(): Promise<void> {
    if (this.pages.length < 2) await this.toggleTab();
    const [one, two] = this.pages;
    const [first, second] = one ? await this.linesOn(one) : [];
    if (!this.context || !one || !two || !first || !second) return;
    const offline = async (off: boolean) => {
      this.offline = off;
      await this.context?.setOffline(off);
    };
    this.say(`across ${this.name(first)} ${this.name(second)}`);
    await offline(true);
    await this.type(one, first);
    this.count += 1;
    await this.studio.agentWrites(first, `across${this.count}.`);
    await offline(false);
    await one.locator(`[data-beat="${first}"] .collision`).waitFor({ timeout: 2000 }).catch(() => undefined);
    await this.type(one, second);
    await wait(900);
    await offline(true);
    await this.takingBack(one, () => one.keyboard.press("ControlOrMeta+z"));
    if (!(await this.enter(two, second))) return;
    await this.write(two, this.name(second));
    const newest = this.words.at(-1) ?? "";
    await wait(100);
    await this.type(one, first);
    await wait(100);
    await this.context.close();
    this.context = await launch(this.browser, this.profile);
    // The app loads and the studio does not answer, so this is what the device alone knows.
    await this.context.route("**/api/**", (route) => route.abort());
    const page = await this.context.newPage();
    await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
    if (this.place === "fields") await benchIsCurrent(page);
    await page.goto(this.studio.address(this.place));
    await expect(this.field(page, second), this.story(`${newest} is on top after a restart`)).toHaveValue(new RegExp(newest));
    await this.context.close();
    this.offline = false;
    await this.start();
    await this.nothingIsLost("after two tabs");
  }

  private async start(): Promise<void> {
    this.context = await launch(this.browser, this.profile);
    this.pages = [await this.open()];
  }

  private async open(): Promise<Page> {
    if (!this.context) throw new Error("The browser is closed.");
    // A tab cannot load its page without a line. What it does after that is the app's business.
    if (this.offline) await this.context.setOffline(false);
    const page = await (this.place === "script" ? this.studio.openScript(this.context) : this.studio.open(this.context));
    if (this.offline) await this.context.setOffline(true);
    return page;
  }

  /** Every word is on a screen, waiting on the device, or in the studio's history of some line. */
  private async missing(): Promise<string[]> {
    const here = [...(await Promise.all(this.pages.map(this.held))), ...(await this.waiting())].join("\n");
    const gone = this.words.filter((word) => !here.includes(word) && !this.takenBack.has(word) && !this.arrived.has(word));
    if (gone.length === 0) return [];
    const lines = await this.studio.everything();
    const past = JSON.stringify(await Promise.all(lines.map(({ id }) => this.studio.history(id))));
    for (const word of gone) if (past.includes(word)) this.arrived.add(word);
    return gone.filter((word) => !this.arrived.has(word));
  }

  private waiting = async (): Promise<string[]> => (this.pages[0] ? this.queued(this.pages[0]) : []);

  private async nothingIsLost(when: string): Promise<void> {
    await expect.poll(() => this.missing(), { message: this.story(`words lost ${when}`), timeout: 4000 }).toEqual([]);
  }

  /** Goes online, decides everything that waits, and checks that both tabs and the studio agree. */
  private async finish(): Promise<void> {
    this.say("finish");
    await this.context?.setOffline(false);
    await expect
      .poll(
        async () => {
          // Bounded, so that a question that keeps coming back fails here instead of hanging.
          for (const page of this.pages) for (let asked = 0; asked < 8 && (await this.decide(page, true)); asked += 1) await wait(150);
          return this.waiting();
        },
        { message: this.story("everything settles in the end"), timeout: 25_000 },
      )
      .toEqual([]);
    await this.nothingIsLost("at the end");
    const live = (await this.studio.everything()).flatMap((each) => (each.kind === "beat" && !each.deleted ? [[each.id, each.data.line]] : []));
    for (const page of this.pages) {
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      const shown = async () => {
        const found = await Promise.all((await this.linesOn(page)).map(async (id) => [id, await this.field(page, id).inputValue()]));
        return found.sort();
      };
      await expect.poll(shown, this.story(`${this.tab(page)} agrees with the studio`)).toEqual(live.sort());
    }
    await this.context?.close();
  }

  async stop(): Promise<void> {
    await this.context?.close().catch(() => undefined);
  }

  private story = (claim: string) => `${claim}\n${this.log.slice(-40).join("\n")}`;
}

/** Runs in the page. A test may not use the clipboard of the machine it runs on. */
function paste(element: Element, text: string): void {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
}

test.describe("torture", () => {
  for (let part = 0; part < PARTS; part += 1) {
    const place = PLACES[part % PLACES.length] ?? "fields";
    test(`torture ${part + 1} of ${PARTS}: ${PER_PART} rounds in the ${place}`, async ({ playwright, browserName }) => {
      test.setTimeout(60_000 + PER_PART * 6000);
      const seed = SEED + part;
      const profile = mkdtempSync(join(tmpdir(), "alm-torture-"));
      const torture = new Torture(await Studio.create(3), place, playwright[browserName], profile, seed);
      try {
        await torture.run(PER_PART);
      } catch (error) {
        console.log(`Run it again with ROUNDS=${ROUNDS} SEED=${SEED}, part ${part + 1}, on ${browserName} at ${base()}`);
        throw error;
      } finally {
        await torture.stop();
        rmSync(profile, { recursive: true, force: true });
      }
    });
  }
});
