import { shipped } from "../shipped.ts";
import { checkConsent } from "../audio/consent.ts";
import type { Controls } from "../audio/manifest.ts";
import { ProgramFailed } from "../audio/program.ts";
import type { Maker, Provenance } from "../audio/provenance.ts";
import type { OutputRights } from "../tools/catalog.ts";
import type { Line, Spoken as Said } from "./adapter.ts";
import { chosenVoice, ModelMissing, type NotReady } from "./model.ts";
import { joinTakes, levelLine, trimSilence } from "./sound.ts";
import { type AboutItself, WarmModel } from "./warm.ts";
import { halve, isSpoken, sentences } from "./words.ts";

export type SpeakRequest = Line & { id: number };
type Answer =
  | ({ type: "spoken"; id: number } & Said)
  | { type: "tooLong"; id: number }
  /** With a code, `message` is a sentence for the director. */
  | { type: "failed"; id: number; message: string; code?: string };
export type SpeakReply = AboutItself | Answer;

/** A line, with what the model that said it lets anybody do with it. `provenance` is there for a model from the catalog. */
export type Spoken = Said & { outputRights: OutputRights; provenance?: Provenance };
/** Who speaks. `sentences` is for a model that says a few at a time. Any other one gets the whole line, because it acts better when it knows how that goes on. */
type Voice = { state: "ready"; plan: object; entry: { outputRights: OutputRights; sentences?: boolean; voices?: Readonly<Record<string, string>>; controls?: Controls }; maker?: Maker };

/** Speaks lines with one warm model: the one that is chosen on this computer. */
export class Speaker {
  private readonly model: WarmModel<Line, Answer>;
  private readonly choose: () => Promise<Voice | NotReady>;

  /** `program` holds the model. One that isn't ALM's own brings its model along. */
  constructor(program?: URL, choose?: () => Promise<Voice | NotReady>) {
    this.model = new WarmModel(program ?? shipped("tts-child.js", new URL("./child.ts", import.meta.url)), "voice");
    this.choose = choose ?? (program ? async () => ({ state: "ready", plan: {}, entry: { outputRights: "unknown" } }) : () => chosenVoice());
  }

  /** Loads the model ahead of the first line, if it is here. It never downloads one, and loads none once `stopping` aborts. */
  async warm(stopping?: AbortSignal): Promise<void> {
    const voice = await this.choose();
    if (voice.state === "ready" && !stopping?.aborted) await this.model.warm(voice.plan);
  }

  /** Whether it can speak, and why not. */
  async status(): Promise<{ state: "ready" } | NotReady> {
    const voice = await this.choose();
    return voice.state === "ready" ? { state: "ready" } : voice;
  }

  /** The voices and the controls of the model that is chosen. Neither when there is none. */
  async about(): Promise<{ voices: readonly string[]; controls: Controls }> {
    const voice = await this.choose();
    const { voices = {}, controls = {} } = voice.state === "ready" ? voice.entry : {};
    return { voices: Object.keys(voices), controls };
  }

  close = (): Promise<void> => this.model.close();

  /** One line, with the silence at both ends removed. All of it is brought to one loudness together, so what is quiet in it stays quieter. */
  async speak(line: Line, signal?: AbortSignal): Promise<Spoken> {
    checkConsent(line);
    // Asked for each line, so a new choice counts from the next one on.
    const chosen = await this.choose();
    if (chosen.state !== "ready") throw new ModelMissing(chosen.message);
    const { entry, maker, plan } = chosen;
    const parts = entry.sentences ? sentences(line.text) : isSpoken(line.text) ? [line.text.trim()] : [];
    const takes: Said[] = [];
    for (const text of parts) takes.push(...(await this.say({ ...line, text }, plan, signal)));
    const sound = levelLine(joinTakes(takes));
    const seed = takes[0]?.seed;
    const durationMs = Math.round((sound.samples.length * 1000) / sound.rate);
    return { ...sound, ...(seed !== undefined && { seed }), outputRights: entry.outputRights, ...(maker && { provenance: { ...maker, ...(seed !== undefined && { seed }), durationMs } }) };
  }

  /** Says a part, in halves for as long as it has more sounds than the model can hold. */
  private async say(line: Line, plan: object, signal: AbortSignal | undefined): Promise<Said[]> {
    const answer = await this.model.ask(line, signal, plan);
    if (answer.type === "spoken") return [{ ...trimSilence(answer), ...(answer.seed !== undefined && { seed: answer.seed }) }];
    if (answer.type === "failed") throw answer.code === undefined ? new Error(answer.message) : new ProgramFailed(answer.code, answer.message);
    if (line.text.length < 2) throw new Error("The voice can't hold that line.");
    const [first, second] = halve(line.text);
    return [...(await this.say({ ...line, text: first }, plan, signal)), ...(await this.say({ ...line, text: second }, plan, signal))];
  }
}
