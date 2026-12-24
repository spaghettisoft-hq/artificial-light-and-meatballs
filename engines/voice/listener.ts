import { type AboutItself, WarmModel } from "./warm.ts";

/** One channel, 16 bits a sample, 16,000 samples a second. */
type Phrase = { sound: Uint8Array };
export type HearRequest = Phrase & { id: number };
type Answer = { type: "heard"; id: number; text: string } | { type: "failed"; id: number; message: string };
export type HearReply = AboutItself | Answer;

/** Writes down what somebody says, with one warm model on this machine. */
export class Listener {
  private readonly model: WarmModel<Phrase, Answer>;

  /** `ear` is the program that holds the model. */
  constructor(ear = new URL("./listener-child.ts", import.meta.url)) {
    this.model = new WarmModel(ear, "listening");
  }

  warm = (): Promise<void> => this.model.warm();
  close = (): Promise<void> => this.model.close();

  /** The words in a phrase, or nothing when nobody speaks. */
  async hear(sound: Uint8Array, signal?: AbortSignal): Promise<string> {
    const answer = await this.model.ask({ sound }, signal);
    if (answer.type === "failed") throw new Error(answer.message);
    return answer.text;
  }
}
