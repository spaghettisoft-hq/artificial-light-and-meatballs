import { run } from "../../../../../engines/tool.ts";
import { NotSent } from "../provider.ts";

/** Runs the Higgsfield CLI and returns the JSON it prints. Throws `CliError` when it stops early or prints something else. */
export type Cli = (args: readonly string[], options?: { signal?: AbortSignal; timeoutMs?: number }) => Promise<unknown>;

/** The CLI did not finish well. `out` is everything it printed before that, because it may hold a job's id. */
export class CliError extends Error {
  override name = "CliError";
  readonly out: string;
  constructor(message: string, out: string, options?: ErrorOptions) {
    super(message, options);
    this.out = out;
  }
}

/** The CLI is signed in on this Mac as the director. ALM never sees its credentials. */
export function higgsfieldCli(command: string): Cli {
  return async (args, { signal, timeoutMs = 60_000 } = {}) => {
    const limits = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])]);
    const chunks: Buffer[] = [];
    const out = (): string => Buffer.concat(chunks).toString("utf8");
    try {
      // `run` gives it no input. Without that, the CLI waits forever for a prompt it thinks is missing.
      // `command` is npm's wrapper, and stopping only that would leave the real program at work.
      await run(command, [...args, "--json", "--no-color"], { signal: limits, group: true, take: (chunk) => void chunks.push(chunk) });
      return JSON.parse(out());
    } catch (error) {
      throw new CliError(error instanceof Error ? error.message : String(error), out(), { cause: error });
    }
  };
}

const saidBy = (error: CliError): string | undefined => /Error: (.+)/.exec(error.message)?.[1]?.trim();

/** What the CLI said about a question that costs nothing, in plain words. */
export function refusal(error: unknown): NotSent | undefined {
  const said = error instanceof CliError ? saidBy(error) : undefined;
  return said ? new NotSent(inPlainWords(said)) : undefined;
}

/**
 * Sentences that prove a paid call bought nothing. The CLI writes the first ones before it sends anything, and
 * the rest are the server turning the request away. An exit code proves nothing, and neither does a sentence
 * that isn't here, so those jobs become `unknown`.
 */
const NOTHING_BOUGHT = [
  /^Unknown params: /, /^Invalid (types|values): /, /^Missing required params: /, /^No model with job_type /, /^No workspace selected/, /^Prompt is required /,
  /^[a-z_]+: Input should be /, /^Not authenticated/, /^Session expired/,
];

/** The CLI's own no to a paid call, when it is one that proves nothing was bought and nothing suggests a job. */
export function provenRefusal(error: unknown): NotSent | undefined {
  if (!(error instanceof CliError) || error.out.trim() !== "") return undefined;
  const said = saidBy(error);
  return said && NOTHING_BOUGHT.some((known) => known.test(said)) ? new NotSent(inPlainWords(said)) : undefined;
}

function inPlainWords(said: string): string {
  if (/session expired|not authenticated|no workspace/i.test(said)) {
    return "Higgsfield is signed out on the Mac that runs jobs. Run `higgsfield auth login` there, then try again.";
  }
  return `Higgsfield didn't accept this: ${said.replace(/\.?$/, ".")}`;
}
