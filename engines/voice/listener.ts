import { shipped } from "../shipped.ts";
import { chosenEar, ModelMissing, type NotReady } from "./model.ts";
import { type AboutItself, WarmModel } from "./warm.ts";

/** One channel, 16 bits a sample, 16,000 samples a second. */
type Phrase = { sound: Uint8Array };
export type HearRequest = Phrase & { id: number };
type Answer = { type: "heard"; id: number; text: string } | { type: "failed"; id: number; message: string };
export type HearReply = AboutItself | Answer;
type Ear = { state: "ready"; plan: object };

/** Writes down what somebody says, with one warm model: the one that is chosen on this computer. */
export class Listener {
  private readonly model: WarmModel<Phrase, Answer>;
  private readonly choose: () => Promise<Ear | NotReady>;

  /** `program` holds the model. One that isn't ALM's own brings its model along. */
  constructor(program?: URL, choose?: () => Promise<Ear | NotReady>) {
    this.model = new WarmModel(program ?? shipped("stt-child.js", new URL("./listener-child.ts", import.meta.url)), "listening");
    this.choose = choose ?? (program ? async () => ({ state: "ready", plan: {} }) : () => chosenEar());
  }

  /** Loads the model ahead of the first phrase, if it is here. It never downloads one, and loads none once `stopping` aborts. */
  async warm(stopping?: AbortSignal): Promise<void> {
    const ear = await this.choose();
    if (ear.state === "ready" && !stopping?.aborted) await this.model.warm(ear.plan);
  }

  /** Whether it can listen, and why not. */
  async status(): Promise<{ state: "ready" } | NotReady> {
    const ear = await this.choose();
    return ear.state === "ready" ? { state: "ready" } : ear;
  }

  close = (): Promise<void> => this.model.close();

  /** The words in a phrase, or nothing when nobody speaks. */
  async hear(sound: Uint8Array, signal?: AbortSignal): Promise<string> {
    const chosen = await this.choose();
    if (chosen.state !== "ready") throw new ModelMissing(chosen.message);
    const answer = await this.model.ask({ sound }, signal, chosen.plan);
    if (answer.type === "failed") throw new Error(answer.message);
    return answer.text;
  }
}
