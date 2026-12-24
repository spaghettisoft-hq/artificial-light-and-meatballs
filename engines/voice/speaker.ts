import { cleanUp, joinTakes, type Sound } from "./sound.ts";
import { type AboutItself, WarmModel } from "./warm.ts";
import { halve, sentences } from "./words.ts";

type Line = { text: string; voice: string; speed: number };
export type SpeakRequest = Line & { id: number };
type Answer =
  | { type: "spoken"; id: number; samples: Float32Array; rate: number }
  | { type: "tooLong"; id: number }
  | { type: "failed"; id: number; message: string };
export type SpeakReply = AboutItself | Answer;

/** Speaks lines with one warm model. */
export class Speaker {
  private readonly model: WarmModel<Line, Answer>;

  /** `voice` is the program that holds the model. */
  constructor(voice = new URL("./child.ts", import.meta.url)) {
    this.model = new WarmModel(voice, "voice");
  }

  warm = (): Promise<void> => this.model.warm();
  close = (): Promise<void> => this.model.close();

  /** One line, with the silence at both ends removed and its level evened out. */
  async speak({ text, voice, speed }: Line, signal?: AbortSignal): Promise<Sound> {
    const takes: Sound[] = [];
    for (const part of sentences(text)) takes.push(...(await this.say({ text: part, voice, speed }, signal)));
    return joinTakes(takes);
  }

  /** Says a part, in halves for as long as it has more sounds than the model can hold. */
  private async say(line: Line, signal: AbortSignal | undefined): Promise<Sound[]> {
    const answer = await this.model.ask(line, signal);
    if (answer.type === "spoken") return [cleanUp({ samples: answer.samples, rate: answer.rate })];
    if (answer.type === "failed") throw new Error(answer.message);
    if (line.text.length < 2) throw new Error("The voice can't hold that line.");
    const [first, second] = halve(line.text);
    return [...(await this.say({ ...line, text: first }, signal)), ...(await this.say({ ...line, text: second }, signal))];
  }
}
