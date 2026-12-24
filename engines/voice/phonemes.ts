import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { shipped } from "../shipped.ts";
import { ToolsError } from "../tools/folder.ts";

export type PhonemeRequest = { id: number; text: string; language: string };
export type PhonemeReply = { id: number; phonemes: string } | { id: number; error: string };

const MARKS = /\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*/u;
const SPLIT = new RegExp(`((?:${MARKS.source})+)`, "u");

/** Tells how words sound, with the program in `phonemizer-child.ts`. If that dies, the next question starts another. */
export class Phonemizer {
  private child: ChildProcess | undefined;
  private readonly waiting = new Map<number, { resolve: (phonemes: string) => void; reject: (error: Error) => void }>();
  private next = 1;
  private readonly folder: string;

  /** `folder` is where the catalog's phonemizer is installed. */
  constructor(folder: string | undefined) {
    // Said before anybody loads a big model for nothing.
    if (!folder || !existsSync(join(folder, "phonemizer.mjs"))) throw new ToolsError("This voice needs the eSpeak NG phonemizer, and it isn't installed.");
    this.folder = folder;
  }

  /** The phonemes of a text, with its punctuation where it was. eSpeak would drop that, and a voice pauses by it. */
  async withMarks(text: string, language: string): Promise<string> {
    // Splitting on a group puts what matched at every other place.
    const parts = text.split(SPLIT).map((part, index) => (index % 2 === 1 || !part ? part : this.ask(part, language)));
    return (await Promise.all(parts)).join("");
  }

  async close(): Promise<void> {
    this.child?.kill("SIGKILL");
  }

  private ask(text: string, language: string): Promise<string> {
    const child = (this.child ??= this.start());
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      child.stdin?.write(`${JSON.stringify({ id, text, language } satisfies PhonemeRequest)}\n`);
    });
  }

  private start(): ChildProcess {
    const program = fileURLToPath(shipped("phonemes-child.js", new URL("./phonemizer-child.ts", import.meta.url)));
    const child = spawn(process.execPath, [program, this.folder], { stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
    const gone = (error: Error): void => {
      if (this.child !== child) return;
      this.child = undefined;
      for (const { reject } of this.waiting.values()) reject(error);
      this.waiting.clear();
    };
    child.once("error", gone);
    child.once("close", () => gone(new Error("The phonemizer stopped.")));
    // Its exit says why.
    child.stdin.on("error", () => undefined);
    createInterface({ input: child.stdout }).on("line", (line) => {
      const reply = readReply(line);
      if (!reply) {
        // Nobody knows whose answer this was, so the next question starts another.
        gone(new Error("The phonemizer gave an answer that ALM can't read."));
        child.kill("SIGKILL");
        return;
      }
      const waiting = this.waiting.get(reply.id);
      this.waiting.delete(reply.id);
      if ("phonemes" in reply) waiting?.resolve(reply.phonemes);
      else waiting?.reject(new Error(reply.error));
    });
    return child;
  }
}

function readReply(line: string): PhonemeReply | undefined {
  try {
    const reply = JSON.parse(line) as PhonemeReply | null;
    return typeof reply?.id === "number" ? reply : undefined;
  } catch {
    return undefined;
  }
}
