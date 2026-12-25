import { shipped } from "../shipped.ts";
import type { OutputRights } from "../tools/catalog.ts";
import type { Line } from "./adapter.ts";
import { chosenVoice, ModelMissing, type NotReady } from "./model.ts";
import { cleanUp, joinTakes, type Sound } from "./sound.ts";
import { type AboutItself, WarmModel } from "./warm.ts";
import { halve, sentences } from "./words.ts";

export type SpeakRequest = Line & { id: number };
type Answer =
  | { type: "spoken"; id: number; samples: Float32Array; rate: number }
  | { type: "tooLong"; id: number }
  | { type: "failed"; id: number; message: string };
export type SpeakReply = AboutItself | Answer;

/** A line, with what the model that said it lets anybody do with it. */
export type Spoken = Sound & { outputRights: OutputRights };
type Voice = { state: "ready"; plan: object; entry: { outputRights: OutputRights } };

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

  close = (): Promise<void> => this.model.close();

  /** One line, with the silence at both ends removed and its level evened out. */
  async speak({ text, voice, speed }: Line, signal?: AbortSignal): Promise<Spoken> {
    // Asked for each line, so a new choice counts from the next one on.
    const chosen = await this.choose();
    if (chosen.state !== "ready") throw new ModelMissing(chosen.message);
    const takes: Sound[] = [];
    for (const part of sentences(text)) takes.push(...(await this.say({ text: part, voice, speed }, chosen.plan, signal)));
    return { ...joinTakes(takes), outputRights: chosen.entry.outputRights };
  }

  /** Says a part, in halves for as long as it has more sounds than the model can hold. */
  private async say(line: Line, plan: object, signal: AbortSignal | undefined): Promise<Sound[]> {
    const answer = await this.model.ask(line, signal, plan);
    if (answer.type === "spoken") return [cleanUp({ samples: answer.samples, rate: answer.rate })];
    if (answer.type === "failed") throw new Error(answer.message);
    if (line.text.length < 2) throw new Error("The voice can't hold that line.");
    const [first, second] = halve(line.text);
    return [...(await this.say({ ...line, text: first }, plan, signal)), ...(await this.say({ ...line, text: second }, plan, signal))];
  }
}
